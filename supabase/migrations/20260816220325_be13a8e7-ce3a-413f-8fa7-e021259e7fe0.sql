-- Roles
DO $$ BEGIN
  CREATE TYPE public.app_role AS ENUM ('admin','analyst','viewer');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users read own roles" ON public.user_roles FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
$$;

CREATE POLICY "admins manage roles" ON public.user_roles FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));

-- Catalog
CREATE TABLE public.catalog_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES public.cloud_connections(id) ON DELETE SET NULL,
  run_id uuid REFERENCES public.load_runs(id) ON DELETE SET NULL,
  dataset_id uuid REFERENCES public.datasets(id) ON DELETE SET NULL,
  provider text NOT NULL,
  layer text NOT NULL DEFAULT 'bronze',
  object_type text NOT NULL DEFAULT 'table',
  database_name text NOT NULL,
  table_name text NOT NULL,
  location text,
  columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  row_count bigint,
  size_bytes bigint,
  last_loaded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider, database_name, table_name)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.catalog_objects TO authenticated;
GRANT ALL ON public.catalog_objects TO service_role;
ALTER TABLE public.catalog_objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY "catalog own" ON public.catalog_objects FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE public.lineage_edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source_object_id uuid REFERENCES public.catalog_objects(id) ON DELETE CASCADE,
  target_object_id uuid NOT NULL REFERENCES public.catalog_objects(id) ON DELETE CASCADE,
  source_label text,
  transform text,
  pipeline_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lineage_edges TO authenticated;
GRANT ALL ON public.lineage_edges TO service_role;
ALTER TABLE public.lineage_edges ENABLE ROW LEVEL SECURITY;
CREATE POLICY "lineage own" ON public.lineage_edges FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Pipelines
CREATE TABLE public.pipelines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES public.architecture_plans(id) ON DELETE SET NULL,
  dataset_id uuid REFERENCES public.datasets(id) ON DELETE SET NULL,
  connection_id uuid REFERENCES public.cloud_connections(id) ON DELETE SET NULL,
  thread_id uuid REFERENCES public.threads(id) ON DELETE SET NULL,
  name text NOT NULL,
  provider text NOT NULL,
  description text,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  incremental_mode text NOT NULL DEFAULT 'full_refresh',
  merge_keys text[] NOT NULL DEFAULT '{}',
  watermark_column text,
  watermark_value text,
  schedule_cron text,
  enabled boolean NOT NULL DEFAULT false,
  last_run_at timestamptz,
  next_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pipelines TO authenticated;
GRANT ALL ON public.pipelines TO service_role;
ALTER TABLE public.pipelines ENABLE ROW LEVEL SECURITY;
CREATE POLICY "pipelines own" ON public.pipelines FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE public.pipeline_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline_id uuid NOT NULL REFERENCES public.pipelines(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'running',
  trigger text NOT NULL DEFAULT 'manual',
  error text,
  stats jsonb NOT NULL DEFAULT '{}'::jsonb,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pipeline_runs TO authenticated;
GRANT ALL ON public.pipeline_runs TO service_role;
ALTER TABLE public.pipeline_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "pipeline runs own" ON public.pipeline_runs FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Quality
CREATE TABLE public.quality_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pipeline_id uuid REFERENCES public.pipelines(id) ON DELETE CASCADE,
  object_id uuid REFERENCES public.catalog_objects(id) ON DELETE CASCADE,
  name text NOT NULL,
  kind text NOT NULL,
  column_name text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  severity text NOT NULL DEFAULT 'warn',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.quality_checks TO authenticated;
GRANT ALL ON public.quality_checks TO service_role;
ALTER TABLE public.quality_checks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "quality checks own" ON public.quality_checks FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE public.quality_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  check_id uuid NOT NULL REFERENCES public.quality_checks(id) ON DELETE CASCADE,
  pipeline_run_id uuid REFERENCES public.pipeline_runs(id) ON DELETE CASCADE,
  passed boolean NOT NULL,
  observed jsonb NOT NULL DEFAULT '{}'::jsonb,
  message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.quality_results TO authenticated;
GRANT ALL ON public.quality_results TO service_role;
ALTER TABLE public.quality_results ENABLE ROW LEVEL SECURITY;
CREATE POLICY "quality results own" ON public.quality_results FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Cost tracking
CREATE TABLE public.cost_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  category text NOT NULL,
  amount_usd numeric NOT NULL DEFAULT 0,
  units jsonb NOT NULL DEFAULT '{}'::jsonb,
  load_run_id uuid REFERENCES public.load_runs(id) ON DELETE SET NULL,
  pipeline_run_id uuid REFERENCES public.pipeline_runs(id) ON DELETE SET NULL,
  object_id uuid REFERENCES public.catalog_objects(id) ON DELETE SET NULL,
  note text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cost_records TO authenticated;
GRANT ALL ON public.cost_records TO service_role;
ALTER TABLE public.cost_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY "cost records own" ON public.cost_records FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Audit log
CREATE TABLE public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.audit_log TO authenticated;
GRANT ALL ON public.audit_log TO service_role;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "audit read own" ON public.audit_log FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE INDEX ON public.catalog_objects (user_id, layer);
CREATE INDEX ON public.lineage_edges (user_id, target_object_id);
CREATE INDEX ON public.pipeline_runs (pipeline_id, started_at DESC);
CREATE INDEX ON public.cost_records (user_id, occurred_at DESC);