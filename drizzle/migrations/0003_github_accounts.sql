CREATE TABLE public.github_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  github_user_id bigint NOT NULL,
  login text NOT NULL,
  avatar_url text,
  scopes text,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, github_user_id)
);
GRANT ALL ON public.github_accounts TO service_role;
ALTER TABLE public.github_accounts ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER github_accounts_set_updated_at BEFORE UPDATE ON public.github_accounts FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
ALTER TABLE public.github_connections ADD COLUMN IF NOT EXISTS account_id uuid REFERENCES public.github_accounts(id) ON DELETE SET NULL;