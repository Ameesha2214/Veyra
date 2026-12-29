-- For projects created before mailboxes existed. Safe to run twice. Adds one table and removes no records.
begin;
create table if not exists mailboxes (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  email text not null check (length(email) between 3 and 254), account_ids uuid[] not null default '{}',
  allowed_at timestamptz, synced_at timestamptz, -- allowed_at is when the user gave permission; empty once withdrawn
  unique (user_id, email)
);
alter table public.mailboxes enable row level security;
drop policy if exists "own rows only" on public.mailboxes;
create policy "own rows only" on public.mailboxes for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.mailboxes from anon;
grant select, insert, update, delete on public.mailboxes to authenticated;
-- The same function as before, with the new table allowed.
create or replace function public.apply_ops(ops jsonb) returns void language plpgsql security invoker set search_path = public as $$
declare op jsonb; t text; cols text; sets text;
begin
  for op in select value from jsonb_array_elements(ops) loop
    t := op->>'table';
    if t not in ('settings','accounts','mailboxes','categories','budgets','month_plans','transactions','matches','imports','alerts','bills','rules','cash_counts','suggestions') then
      raise exception 'Unknown table';
    end if;
    if op->>'type' = 'delete' then
      execute format('delete from public.%I where id in (select value::uuid from jsonb_array_elements_text($1))', t) using op->'ids';
    elsif op->>'type' = 'upsert' then
      select string_agg(quote_ident(attname), ',' order by attnum),
             -- emailed_at belongs to the server: a second device must not reset it and trigger another email.
             string_agg(format('%1$I = excluded.%1$I', attname), ',' order by attnum) filter (where attname not in ('id','user_id','created_at','emailed_at'))
        into cols, sets
        from pg_attribute where attrelid = format('public.%I', t)::regclass and attnum > 0 and not attisdropped;
      execute format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) on conflict (id) do update set %3$s', t, cols, sets) using op->'rows';
    else raise exception 'Unknown operation';
    end if;
  end loop;
end $$;
commit;
notify pgrst, 'reload schema';
