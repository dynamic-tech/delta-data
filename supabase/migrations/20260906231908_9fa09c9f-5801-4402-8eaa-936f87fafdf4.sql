DROP INDEX IF EXISTS public.messages_ai_message_id_key;
CREATE UNIQUE INDEX messages_ai_message_id_key ON public.messages USING btree (ai_message_id);