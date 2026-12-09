-- Vespa Ladder: run once in Supabase → SQL Editor.
-- Same project as the other Court Control sites. Creates a NEW table only;
-- existing tables (ladder_kv, pys_log, and every past tournament) are not changed or deleted.
-- Uses the existing public.pys_is_official() function, so the same official emails can run it.

create table if not exists public.vespa_kv (
  key        text primary key,            -- 'state' (players + games) or 'photo:<playerId>'
  value      jsonb not null,
  rev        integer not null default 0,  -- bumps on every save; stops two helpers overwriting each other
  updated_at timestamptz not null default now()
);

alter table public.vespa_kv enable row level security;

drop policy if exists "vespa read"   on public.vespa_kv;
drop policy if exists "vespa insert" on public.vespa_kv;
drop policy if exists "vespa update" on public.vespa_kv;
drop policy if exists "vespa delete" on public.vespa_kv;

create policy "vespa read"   on public.vespa_kv for select using (true);
create policy "vespa insert" on public.vespa_kv for insert to authenticated with check (public.pys_is_official());
create policy "vespa update" on public.vespa_kv for update to authenticated using (public.pys_is_official()) with check (public.pys_is_official());
create policy "vespa delete" on public.vespa_kv for delete to authenticated using (public.pys_is_official());

grant usage on schema public to anon, authenticated;
grant select on public.vespa_kv to anon, authenticated;
grant insert, update, delete on public.vespa_kv to authenticated;

-- Live updates for players' phones and the TV
do $$
begin
  alter publication supabase_realtime add table public.vespa_kv;
exception when duplicate_object then null;
end $$;
