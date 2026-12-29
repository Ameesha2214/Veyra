-- The invite list. Safe to run twice. After this, switch on the hook BEFORE allowing sign-ups (see README).
begin;
create table if not exists public.invited_testers (
  email text primary key check (email like '%_@_%'),
  added_at timestamptz not null default now()
);
-- Capital letters and spaces never matter: every address is tidied as it is added.
create or replace function public.tidy_email(e text) returns text language sql immutable set search_path = '' as $$
  select lower(regexp_replace(e, '\s', '', 'g'))
$$;
create or replace function public.tidy_invite() returns trigger language plpgsql set search_path = '' as $$
begin new.email := public.tidy_email(new.email); return new; end $$;
create or replace trigger tidy_invite before insert or update on public.invited_testers for each row execute function public.tidy_invite();

-- Supabase calls this on its server before it creates any user. Anyone not on the list is refused.
create or replace function public.only_invited_testers(event jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
begin
  if exists (select 1 from public.invited_testers where email = public.tidy_email(event->'user'->>'email')) then return '{}'::jsonb; end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Veyra is open to invited testers only for now.'));
end $$;

-- App users and visitors can neither read nor change the list. Only Supabase's sign-up service can read it.
alter table public.invited_testers enable row level security;
revoke all on public.invited_testers from public, anon, authenticated;
drop policy if exists "sign-up service reads" on public.invited_testers;
create policy "sign-up service reads" on public.invited_testers for select to supabase_auth_admin using (true);
grant usage on schema public to supabase_auth_admin;
grant select on public.invited_testers to supabase_auth_admin;
revoke execute on function public.only_invited_testers(jsonb), public.tidy_email(text), public.tidy_invite() from public, anon, authenticated;
grant execute on function public.only_invited_testers(jsonb), public.tidy_email(text) to supabase_auth_admin;
commit;
notify pgrst, 'reload schema';
