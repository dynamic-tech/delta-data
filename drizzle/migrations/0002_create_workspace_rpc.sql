CREATE OR REPLACE FUNCTION public.create_workspace(_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE ws uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF length(trim(coalesce(_name,''))) = 0 OR length(_name) > 80 THEN RAISE EXCEPTION 'Workspace name must be 1-80 characters'; END IF;
  INSERT INTO public.workspaces (name, created_by) VALUES (trim(_name), auth.uid()) RETURNING id INTO ws;
  INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES (ws, auth.uid(), 'owner');
  RETURN ws;
END; $$;
REVOKE EXECUTE ON FUNCTION public.create_workspace(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_workspace(text) TO authenticated;