CREATE TABLE public.github_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  scope text NOT NULL DEFAULT 'workspace' CHECK (scope IN ('workspace','user')),
  label text NOT NULL,
  repo_owner text NOT NULL,
  repo_name text NOT NULL,
  default_branch text NOT NULL DEFAULT 'main',
  base_path text NOT NULL DEFAULT 'delta',
  auth_type text NOT NULL DEFAULT 'pat' CHECK (auth_type IN ('pat','oauth')),
  account_login text,
  status text NOT NULL DEFAULT 'configured',
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.github_credentials (
  connection_id uuid PRIMARY KEY REFERENCES public.github_connections(id) ON DELETE CASCADE,
  workspace_id uuid,
  user_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.threads ADD COLUMN IF NOT EXISTS github_connection_id uuid REFERENCES public.github_connections(id) ON DELETE SET NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.github_connections TO authenticated;
GRANT ALL ON public.github_connections TO service_role;
GRANT ALL ON public.github_credentials TO service_role;

ALTER TABLE public.github_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.github_credentials ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read workspace or own github repos"
  ON public.github_connections FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id) AND (scope = 'workspace' OR user_id = auth.uid()));

CREATE POLICY "write role adds github repos"
  ON public.github_connections FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND public.can_write_workspace(workspace_id)
    AND (scope = 'user' OR public.can_admin_workspace(workspace_id))
  );

CREATE POLICY "owners and admins update github repos"
  ON public.github_connections FOR UPDATE TO authenticated
  USING (
    public.is_workspace_member(workspace_id)
    AND (
      (scope = 'user' AND user_id = auth.uid() AND public.can_write_workspace(workspace_id))
      OR (scope = 'workspace' AND public.can_admin_workspace(workspace_id))
    )
  );

CREATE POLICY "owners and admins delete github repos"
  ON public.github_connections FOR DELETE TO authenticated
  USING (
    public.is_workspace_member(workspace_id)
    AND (
      (scope = 'user' AND user_id = auth.uid() AND public.can_write_workspace(workspace_id))
      OR (scope = 'workspace' AND public.can_admin_workspace(workspace_id))
    )
  );

CREATE TRIGGER github_connections_set_updated_at
  BEFORE UPDATE ON public.github_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER github_credentials_set_updated_at
  BEFORE UPDATE ON public.github_credentials
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.enforce_github_connection_quota()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  used int;
BEGIN
  IF NEW.scope = 'workspace' THEN
    SELECT count(*) INTO used FROM public.github_connections
      WHERE workspace_id = NEW.workspace_id AND scope = 'workspace' AND id <> NEW.id;
    IF used >= 10 THEN
      RAISE EXCEPTION 'This workspace already has 10 shared GitHub repositories.';
    END IF;
  ELSE
    SELECT count(*) INTO used FROM public.github_connections
      WHERE workspace_id = NEW.workspace_id AND scope = 'user' AND user_id = NEW.user_id AND id <> NEW.id;
    IF used >= 10 THEN
      RAISE EXCEPTION 'You already have 10 personal GitHub repositories in this workspace.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER github_connections_quota
  BEFORE INSERT OR UPDATE ON public.github_connections
  FOR EACH ROW EXECUTE FUNCTION public.enforce_github_connection_quota();

CREATE INDEX github_connections_ws_idx ON public.github_connections (workspace_id, scope);