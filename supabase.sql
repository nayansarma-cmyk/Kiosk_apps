-- One-time setup for the kiosk app library. Run this in the Supabase SQL editor.

create table if not exists public.kiosk_apps (
  id text primary key,
  data jsonb not null
);

-- No policies are added, so only the server (service role key) can read or write.
alter table public.kiosk_apps enable row level security;
