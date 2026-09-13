-- 1. Roles + core tables
DO $$ BEGIN
  CREATE TYPE public.workspace_role AS ENUM ('owner','admin','analyst','viewer');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspaces TO authenticated;
GRANT ALL ON public.workspaces TO service_role;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.workspace_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.workspace_role NOT NULL DEFAULT 'analyst',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_members TO authenticated;
GRANT ALL ON public.workspace_members TO service_role;
ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.workspace_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  email text NOT NULL,
  role public.workspace_role NOT NULL DEFAULT 'analyst',
  token text NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(24), 'hex'),
  invited_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, email)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_invites TO authenticated;
GRANT ALL ON public.workspace_invites TO service_role;
ALTER TABLE public.workspace_invites ENABLE ROW LEVEL SECURITY;

-- 2. Security-definer helpers (no recursion)
CREATE OR REPLACE FUNCTION public.workspace_role_of(_workspace_id uuid, _user_id uuid DEFAULT auth.uid())
RETURNS public.workspace_role LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM public.workspace_members WHERE workspace_id = _workspace_id AND user_id = _user_id
$$;

CREATE OR REPLACE FUNCTION public.is_workspace_member(_workspace_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.workspace_members WHERE workspace_id = _workspace_id AND user_id = auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.can_write_workspace(_workspace_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE workspace_id = _workspace_id AND user_id = auth.uid()
      AND role IN ('owner','admin','analyst')
  )
$$;

CREATE OR REPLACE FUNCTION public.can_admin_workspace(_workspace_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE workspace_id = _workspace_id AND user_id = auth.uid()
      AND role IN ('owner','admin')
  )
$$;

-- 3. Policies for workspace tables
DROP POLICY IF EXISTS workspaces_select ON public.workspaces;
CREATE POLICY workspaces_select ON public.workspaces FOR SELECT TO authenticated
  USING (public.is_workspace_member(id));
DROP POLICY IF EXISTS workspaces_insert ON public.workspaces;
CREATE POLICY workspaces_insert ON public.workspaces FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid());
DROP POLICY IF EXISTS workspaces_update ON public.workspaces;
CREATE POLICY workspaces_update ON public.workspaces FOR UPDATE TO authenticated
  USING (public.can_admin_workspace(id)) WITH CHECK (public.can_admin_workspace(id));
DROP POLICY IF EXISTS workspaces_delete ON public.workspaces;
CREATE POLICY workspaces_delete ON public.workspaces FOR DELETE TO authenticated
  USING (public.workspace_role_of(id) = 'owner');

DROP POLICY IF EXISTS members_select ON public.workspace_members;
CREATE POLICY members_select ON public.workspace_members FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_workspace_member(workspace_id));
DROP POLICY IF EXISTS members_write ON public.workspace_members;
CREATE POLICY members_write ON public.workspace_members FOR ALL TO authenticated
  USING (public.can_admin_workspace(workspace_id))
  WITH CHECK (public.can_admin_workspace(workspace_id));

DROP POLICY IF EXISTS invites_admin ON public.workspace_invites;
CREATE POLICY invites_admin ON public.workspace_invites FOR ALL TO authenticated
  USING (public.can_admin_workspace(workspace_id))
  WITH CHECK (public.can_admin_workspace(workspace_id));

-- 4. Add workspace_id to all shared tables
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'datasets','threads','messages','architecture_plans','generated_artifacts','dataset_profiles',
    'cloud_connections','cloud_credentials','load_runs','load_run_events','catalog_objects',
    'lineage_edges','pipelines','pipeline_runs','quality_checks','quality_results','cost_records','audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE', t);
  END LOOP;
END $$;

-- 5. Backfill: one personal workspace per existing user
INSERT INTO public.workspaces (id, name, created_by)
SELECT gen_random_uuid(), COALESCE(split_part(u.email,'@',1),'My') || '''s workspace', u.id
FROM auth.users u
WHERE NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.created_by = u.id);

INSERT INTO public.workspace_members (workspace_id, user_id, role)
SELECT w.id, w.created_by, 'owner' FROM public.workspaces w
ON CONFLICT (workspace_id, user_id) DO NOTHING;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'datasets','threads','messages','architecture_plans','generated_artifacts','dataset_profiles',
    'cloud_connections','cloud_credentials','load_runs','load_run_events','catalog_objects',
    'lineage_edges','pipelines','pipeline_runs','quality_checks','quality_results','cost_records','audit_log'
  ] LOOP
    EXECUTE format(
      'UPDATE public.%I s SET workspace_id = w.id FROM public.workspaces w WHERE s.workspace_id IS NULL AND w.created_by = s.user_id', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (workspace_id)', t || '_workspace_id_idx', t);
  END LOOP;
END $$;

-- 6. Replace user-scoped policies with workspace-scoped ones
DROP POLICY IF EXISTS "plans_own" ON public.architecture_plans;
DROP POLICY IF EXISTS "audit read own" ON public.audit_log;
DROP POLICY IF EXISTS "catalog own" ON public.catalog_objects;
DROP POLICY IF EXISTS "conns_own" ON public.cloud_connections;
DROP POLICY IF EXISTS "cost records own" ON public.cost_records;
DROP POLICY IF EXISTS "profiles_own_ds" ON public.dataset_profiles;
DROP POLICY IF EXISTS "datasets_own" ON public.datasets;
DROP POLICY IF EXISTS "artifacts_own" ON public.generated_artifacts;
DROP POLICY IF EXISTS "lineage own" ON public.lineage_edges;
DROP POLICY IF EXISTS "Users read their own load run events" ON public.load_run_events;
DROP POLICY IF EXISTS "Users manage their own load runs" ON public.load_runs;
DROP POLICY IF EXISTS "messages_own" ON public.messages;
DROP POLICY IF EXISTS "pipeline runs own" ON public.pipeline_runs;
DROP POLICY IF EXISTS "pipelines own" ON public.pipelines;
DROP POLICY IF EXISTS "quality checks own" ON public.quality_checks;
DROP POLICY IF EXISTS "quality results own" ON public.quality_results;
DROP POLICY IF EXISTS "threads_own" ON public.threads;

DO $$
DECLARE t text;
BEGIN
  -- member read + writer write
  FOREACH t IN ARRAY ARRAY[
    'datasets','threads','messages','architecture_plans','generated_artifacts','dataset_profiles',
    'load_runs','catalog_objects','lineage_edges','pipelines','pipeline_runs','quality_checks','quality_results','cost_records'
  ] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id))', t || '_ws_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.can_write_workspace(workspace_id) AND user_id = auth.uid())', t || '_ws_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.can_write_workspace(workspace_id)) WITH CHECK (public.can_write_workspace(workspace_id))', t || '_ws_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.can_write_workspace(workspace_id))', t || '_ws_delete', t);
  END LOOP;

  -- read-only history tables
  FOREACH t IN ARRAY ARRAY['audit_log','load_run_events'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id))', t || '_ws_select', t);
  END LOOP;
END $$;

-- cloud connections: members read, admins manage
CREATE POLICY cloud_connections_ws_select ON public.cloud_connections FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY cloud_connections_ws_write ON public.cloud_connections FOR ALL TO authenticated
  USING (public.can_admin_workspace(workspace_id))
  WITH CHECK (public.can_admin_workspace(workspace_id));

-- 7. New signups get a personal workspace and auto-accept pending invites
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ws uuid;
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data->>'display_name', split_part(NEW.email,'@',1)))
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (name, created_by)
  VALUES (COALESCE(split_part(NEW.email,'@',1),'My') || '''s workspace', NEW.id)
  RETURNING id INTO ws;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (ws, NEW.id, 'owner')
  ON CONFLICT (workspace_id, user_id) DO NOTHING;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  SELECT i.workspace_id, NEW.id, i.role
  FROM public.workspace_invites i
  WHERE lower(i.email) = lower(NEW.email) AND i.accepted_at IS NULL AND i.expires_at > now()
  ON CONFLICT (workspace_id, user_id) DO NOTHING;

  UPDATE public.workspace_invites
  SET accepted_at = now(), accepted_by = NEW.id
  WHERE lower(email) = lower(NEW.email) AND accepted_at IS NULL AND expires_at > now();

  RETURN NEW;
END; $$;

-- 8. Accept an invite by token (for existing signed-in users)
CREATE OR REPLACE FUNCTION public.accept_workspace_invite(_token text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE inv public.workspace_invites;
BEGIN
  SELECT * INTO inv FROM public.workspace_invites
  WHERE token = _token AND accepted_at IS NULL AND expires_at > now();
  IF inv.id IS NULL THEN RAISE EXCEPTION 'Invite is invalid or has expired'; END IF;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (inv.workspace_id, auth.uid(), inv.role)
  ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  UPDATE public.workspace_invites SET accepted_at = now(), accepted_by = auth.uid() WHERE id = inv.id;
  RETURN inv.workspace_id;
END; $$;

REVOKE ALL ON FUNCTION public.accept_workspace_invite(text) FROM public;
GRANT EXECUTE ON FUNCTION public.accept_workspace_invite(text) TO authenticated;
