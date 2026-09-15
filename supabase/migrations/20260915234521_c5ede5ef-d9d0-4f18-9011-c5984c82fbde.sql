ALTER TABLE public.cloud_connections
  ADD COLUMN IF NOT EXISTS tenant_id TEXT,
  ADD COLUMN IF NOT EXISTS subscription_id TEXT;

-- Backfill the pin for Azure accounts that already have credentials stored in plaintext form.
COMMENT ON COLUMN public.cloud_connections.tenant_id IS 'Azure directory (tenant) this account is pinned to.';
COMMENT ON COLUMN public.cloud_connections.subscription_id IS 'Azure subscription this account is pinned to.';