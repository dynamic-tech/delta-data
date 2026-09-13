-- 1. Per-user vs per-workspace cloud connections
ALTER TABLE public.cloud_connections
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'workspace';

ALTER TABLE public.cloud_connections
  DROP CONSTRAINT IF EXISTS cloud_connections_scope_check;
ALTER TABLE public.cloud_connections
  ADD CONSTRAINT cloud_connections_scope_check CHECK (scope IN ('workspace','user'));

DROP POLICY IF EXISTS cloud_connections_ws_select ON public.cloud_connections;
DROP POLICY IF EXISTS cloud_connections_ws_write ON public.cloud_connections;

CREATE POLICY cloud_connections_select ON public.cloud_connections
  FOR SELECT TO authenticated
  USING (is_workspace_member(workspace_id) AND (scope = 'workspace' OR user_id = auth.uid()));

CREATE POLICY cloud_connections_insert ON public.cloud_connections
  FOR INSERT TO authenticated
  WITH CHECK (
    (scope = 'user' AND user_id = auth.uid() AND can_write_workspace(workspace_id))
    OR (scope = 'workspace' AND can_admin_workspace(workspace_id))
  );

CREATE POLICY cloud_connections_update ON public.cloud_connections
  FOR UPDATE TO authenticated
  USING (
    (scope = 'user' AND user_id = auth.uid() AND can_write_workspace(workspace_id))
    OR (scope = 'workspace' AND can_admin_workspace(workspace_id))
  )
  WITH CHECK (
    (scope = 'user' AND user_id = auth.uid() AND can_write_workspace(workspace_id))
    OR (scope = 'workspace' AND can_admin_workspace(workspace_id))
  );

CREATE POLICY cloud_connections_delete ON public.cloud_connections
  FOR DELETE TO authenticated
  USING (
    (scope = 'user' AND user_id = auth.uid() AND can_write_workspace(workspace_id))
    OR (scope = 'workspace' AND can_admin_workspace(workspace_id))
  );

-- 2. Max 10 connections per workspace (shared) and per user (personal, per workspace)
CREATE OR REPLACE FUNCTION public.enforce_connection_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cnt integer;
BEGIN
  IF NEW.scope = 'user' THEN
    SELECT count(*) INTO cnt FROM public.cloud_connections
      WHERE workspace_id = NEW.workspace_id AND user_id = NEW.user_id AND scope = 'user'
        AND (TG_OP = 'INSERT' OR id <> NEW.id);
    IF cnt >= 10 THEN
      RAISE EXCEPTION 'You already have 10 personal cloud providers configured. Remove one first.';
    END IF;
  ELSE
    SELECT count(*) INTO cnt FROM public.cloud_connections
      WHERE workspace_id = NEW.workspace_id AND scope = 'workspace'
        AND (TG_OP = 'INSERT' OR id <> NEW.id);
    IF cnt >= 10 THEN
      RAISE EXCEPTION 'This workspace already has 10 shared cloud providers configured. Remove one first.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_connection_limit() FROM public, anon;

DROP TRIGGER IF EXISTS cloud_connections_limit ON public.cloud_connections;
CREATE TRIGGER cloud_connections_limit
  BEFORE INSERT OR UPDATE ON public.cloud_connections
  FOR EACH ROW EXECUTE FUNCTION public.enforce_connection_limit();

-- 3. Direct deployments to the provider
CREATE TABLE IF NOT EXISTS public.cloud_deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES public.cloud_connections(id) ON DELETE SET NULL,
  provider text NOT NULL,
  mode text NOT NULL DEFAULT 'native',
  status text NOT NULL DEFAULT 'running',
  error text,
  plan_id uuid,
  load_run_id uuid,
  pipeline_id uuid,
  project_name text,
  external_ref text,
  resources jsonb NOT NULL DEFAULT '[]'::jsonb,
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.cloud_deployment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deployment_id uuid NOT NULL REFERENCES public.cloud_deployments(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  step text NOT NULL,
  level text NOT NULL DEFAULT 'info',
  message text NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cloud_deployments_ws_idx ON public.cloud_deployments(workspace_id, started_at DESC);
CREATE INDEX IF NOT EXISTS cloud_deployment_events_dep_idx ON public.cloud_deployment_events(deployment_id, created_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.cloud_deployments TO authenticated;
GRANT ALL ON public.cloud_deployments TO service_role;
GRANT SELECT ON public.cloud_deployment_events TO authenticated;
GRANT ALL ON public.cloud_deployment_events TO service_role;

ALTER TABLE public.cloud_deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_deployment_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY cloud_deployments_select ON public.cloud_deployments
  FOR SELECT TO authenticated USING (is_workspace_member(workspace_id));
CREATE POLICY cloud_deployments_insert ON public.cloud_deployments
  FOR INSERT TO authenticated WITH CHECK (can_write_workspace(workspace_id) AND user_id = auth.uid());
CREATE POLICY cloud_deployments_update ON public.cloud_deployments
  FOR UPDATE TO authenticated USING (can_write_workspace(workspace_id)) WITH CHECK (can_write_workspace(workspace_id));
CREATE POLICY cloud_deployments_delete ON public.cloud_deployments
  FOR DELETE TO authenticated USING (can_admin_workspace(workspace_id));

CREATE POLICY cloud_deployment_events_select ON public.cloud_deployment_events
  FOR SELECT TO authenticated USING (is_workspace_member(workspace_id));