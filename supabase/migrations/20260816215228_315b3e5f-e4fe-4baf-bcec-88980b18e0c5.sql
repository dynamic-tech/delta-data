-- Cloud credentials (server-only access; never exposed to the browser)
CREATE TABLE public.cloud_credentials (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  connection_id UUID NOT NULL REFERENCES public.cloud_connections(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (connection_id)
);
GRANT ALL ON public.cloud_credentials TO service_role;
ALTER TABLE public.cloud_credentials ENABLE ROW LEVEL SECURITY;
-- No policies for anon/authenticated: only server-side service role may read/write.

-- Load runs
CREATE TABLE public.load_runs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_id UUID REFERENCES public.architecture_plans(id) ON DELETE SET NULL,
  connection_id UUID REFERENCES public.cloud_connections(id) ON DELETE SET NULL,
  dataset_id UUID REFERENCES public.datasets(id) ON DELETE SET NULL,
  thread_id UUID REFERENCES public.threads(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  target JSONB,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.load_runs TO authenticated;
GRANT ALL ON public.load_runs TO service_role;
ALTER TABLE public.load_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage their own load runs" ON public.load_runs FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE public.load_run_events (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES public.load_runs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  step TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT ON public.load_run_events TO authenticated;
GRANT ALL ON public.load_run_events TO service_role;
ALTER TABLE public.load_run_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read their own load run events" ON public.load_run_events FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE INDEX idx_load_run_events_run ON public.load_run_events(run_id, created_at);
CREATE INDEX idx_load_runs_user ON public.load_runs(user_id, started_at DESC);