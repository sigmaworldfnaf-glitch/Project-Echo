-- Rodar no SQL Editor do Supabase, UMA vez.
-- Adiciona a coluna que impede mensagens duplicadas.
alter table messages add column if not exists client_message_id text;

create unique index if not exists messages_client_dedupe
  on messages (conversation_id, client_message_id, role)
  where client_message_id is not null;
