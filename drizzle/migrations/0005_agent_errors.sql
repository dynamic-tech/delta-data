CREATE TABLE public.agent_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  thread_id uuid,
  workspace_id uuid,
  source text NOT NULL DEFAULT 'chat',
  message text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.agent_errors TO authenticated;
GRANT ALL ON public.agent_errors TO service_role;
ALTER TABLE public.agent_errors ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read agent errors" ON public.agent_errors FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin')));
CREATE INDEX agent_errors_created_idx ON public.agent_errors (created_at desc);
CREATE INDEX agent_errors_user_idx ON public.agent_errors (user_id, created_at desc);