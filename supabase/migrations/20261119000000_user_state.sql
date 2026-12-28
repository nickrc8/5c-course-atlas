-- One row per signed-in user holding their Atlas data (schedule, college, majors, completed
-- requirements, notes). Guests never touch this table: they use localStorage only.
create table if not exists public.user_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  state jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object' and pg_column_size(state) < 512 * 1024),
  updated_at timestamptz not null default now()
);

alter table public.user_state enable row level security;

create policy "own row: select" on public.user_state for select to authenticated using (auth.uid() = user_id);
create policy "own row: insert" on public.user_state for insert to authenticated with check (auth.uid() = user_id);
create policy "own row: update" on public.user_state for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own row: delete" on public.user_state for delete to authenticated using (auth.uid() = user_id);

-- signed-out visitors have no business with this table at all
revoke all on public.user_state from anon;
