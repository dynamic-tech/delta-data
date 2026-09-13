CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE TABLE public.workspace_governance_rules (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid NOT NULL UNIQUE REFERENCES public.workspaces(id) ON DELETE CASCADE,
  max_null_pct numeric NOT NULL DEFAULT 30,
  max_duplicate_pct numeric NOT NULL DEFAULT 5,
  min_row_count bigint NOT NULL DEFAULT 100,
  max_monthly_cost_usd numeric NOT NULL DEFAULT 500,
  cost_tolerance_pct numeric NOT NULL DEFAULT 20,
  require_preflight boolean NOT NULL DEFAULT true,
  block_on_fail boolean NOT NULL DEFAULT false,
  notes text,
  updated_by uuid REFERENCES auth.users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_governance_rules TO authenticated;
GRANT ALL ON public.workspace_governance_rules TO service_role;

ALTER TABLE public.workspace_governance_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Members can view their workspace rules"
  ON public.workspace_governance_rules FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));

CREATE POLICY "Admins can create workspace rules"
  ON public.workspace_governance_rules FOR INSERT TO authenticated
  WITH CHECK (public.can_admin_workspace(workspace_id));

CREATE POLICY "Admins can update workspace rules"
  ON public.workspace_governance_rules FOR UPDATE TO authenticated
  USING (public.can_admin_workspace(workspace_id))
  WITH CHECK (public.can_admin_workspace(workspace_id));

CREATE POLICY "Admins can delete workspace rules"
  ON public.workspace_governance_rules FOR DELETE TO authenticated
  USING (public.can_admin_workspace(workspace_id));

CREATE TRIGGER update_workspace_governance_rules_updated_at
  BEFORE UPDATE ON public.workspace_governance_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();