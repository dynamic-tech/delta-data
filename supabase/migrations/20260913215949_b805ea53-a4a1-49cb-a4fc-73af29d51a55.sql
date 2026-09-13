DROP INDEX IF EXISTS public.catalog_objects_user_id_provider_database_name_table_name_idx;
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.catalog_objects'::regclass AND contype = 'u'
  LOOP
    EXECUTE format('ALTER TABLE public.catalog_objects DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS catalog_objects_ws_object_key
  ON public.catalog_objects (workspace_id, provider, database_name, table_name);