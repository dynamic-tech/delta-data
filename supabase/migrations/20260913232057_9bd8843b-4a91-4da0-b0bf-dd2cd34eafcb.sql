ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS seq BIGINT GENERATED ALWAYS AS IDENTITY;
CREATE INDEX IF NOT EXISTS messages_thread_seq_idx ON public.messages (thread_id, seq);