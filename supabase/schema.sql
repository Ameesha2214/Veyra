-- Veyra database. Run once in the Supabase SQL editor (safe to run on an empty project).
-- Every table belongs to one user, and row level security stops anyone else from reading it.
-- Money is stored as whole paise.

create table settings (
  id uuid primary key, user_id uuid not null unique references auth.users on delete cascade, created_at timestamptz not null default now(),
  onboarded_at timestamptz, methods text[] not null default '{}', mute_all boolean not null default false, snooze_until timestamptz,
  browser_alerts boolean not null default false, email_alerts boolean not null default false,
  email_capture boolean not null default false, gmail_synced_at timestamptz
);
create table accounts (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  name text not null check (length(name) between 1 and 80), kind text not null check (kind in ('bank','card','wallet','cash')),
  last4 text check (last4 ~ '^\d{4}$'), -- full account numbers are never stored
  balance bigint, balance_on date
);
create table mailboxes (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  email text not null check (length(email) between 3 and 254), account_ids uuid[] not null default '{}',
  allowed_at timestamptz, synced_at timestamptz, -- allowed_at is when the user gave permission; empty once withdrawn
  unique (user_id, email)
);
create table categories (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  key text, name text not null check (length(name) between 1 and 60), is_planned boolean not null default false,
  is_everyday boolean not null default true, muted boolean not null default false, snooze_until timestamptz, archived boolean not null default false
);
create table budgets (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  month text not null check (month ~ '^\d{4}-\d{2}$'), category_id uuid not null references categories on delete cascade,
  original_amount bigint not null check (original_amount >= 0), current_amount bigint not null check (current_amount >= 0),
  unique (user_id, month, category_id)
);
create table month_plans (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  month text not null check (month ~ '^\d{4}-\d{2}$'), original_total bigint not null check (original_total >= 0),
  copied boolean not null default false, confirmed_at timestamptz, complete_at timestamptz, unique (user_id, month)
);
create table transactions (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  account_id uuid not null references accounts on delete cascade, date date not null, time text,
  amount bigint not null check (amount > 0), currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  direction text not null check (direction in ('in','out')),
  kind text not null check (kind in ('expense','emi','card_bill','transfer','withdrawal','saving','refund','income')),
  status text not null check (status in ('settled','pending','failed')),
  category_id uuid references categories on delete set null, previous_category_id uuid,
  merchant text not null, note text not null default '',
  source text not null check (source in ('manual','statement','email')), seen_in text[] not null default '{}', source_keys text[] not null default '{}',
  ref text, my_share bigint check (my_share >= 0 and my_share <= amount),
  refund_of uuid references transactions on delete set null, pair_id uuid, held boolean not null default false, review text
);
create index on transactions (user_id, date);
create table matches (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  transaction_id uuid not null references transactions on delete cascade, candidate jsonb not null,
  reason text not null check (reason in ('amount','possible')), status text not null check (status in ('open','existing','incoming','both'))
);
create table imports (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  account_id uuid references accounts on delete cascade, source text not null check (source in ('statement','email')), file_name text not null,
  period_start date not null, period_end date not null, rows_total int not null, rows_added int not null
);
create table alerts (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  month text not null, category_id uuid references categories on delete cascade, threshold int not null check (threshold in (70,90,100)),
  spent bigint not null, limit_amount bigint not null, data_as_of date not null, superseded boolean not null default false,
  read_at timestamptz, acted_at timestamptz, emailed_at timestamptz, dismissed_at timestamptz, -- no category means the whole month
  unique (user_id, month, category_id, threshold) -- one alert per threshold per month
);
create table bills (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  name text not null, amount bigint not null check (amount > 0), due date not null, category_id uuid references categories on delete set null,
  monthly boolean not null default false, status text not null check (status in ('upcoming','paid','cancelled')),
  transaction_id uuid references transactions on delete set null, source text not null, source_key text
);
create table rules (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  pattern text not null, category_id uuid not null references categories on delete cascade
);
create table cash_counts (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  date date not null, amount bigint not null check (amount >= 0)
);
create table suggestions (
  id uuid primary key, user_id uuid not null references auth.users on delete cascade, created_at timestamptz not null default now(),
  kind text not null check (kind in ('weekly','reallocation')), key text not null, title text not null, body text not null,
  tx_ids uuid[] not null default '{}', from_category_id uuid, to_category_id uuid, amount bigint,
  status text not null check (status in ('open','accepted','dismissed'))
);

do $$
declare t text;
begin
  foreach t in array array['settings','accounts','mailboxes','categories','budgets','month_plans','transactions','matches','imports','alerts','bills','rules','cash_counts','suggestions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "own rows only" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    if t not in ('settings','mailboxes','transactions') then execute format('create index on public.%I (user_id)', t); end if;
  end loop;
end $$;

-- Applies one user action in a single transaction: all of it is saved, or none of it.
-- Runs with the caller's own rights, so row level security still applies.
create function public.apply_ops(ops jsonb) returns void language plpgsql security invoker set search_path = public as $$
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

create function public.delete_my_records() returns void language plpgsql security invoker set search_path = public as $$
begin
  delete from matches where user_id = auth.uid();
  delete from bills where user_id = auth.uid();
  delete from transactions where user_id = auth.uid();
  delete from imports where user_id = auth.uid();
  delete from alerts where user_id = auth.uid();
  delete from rules where user_id = auth.uid();
  delete from cash_counts where user_id = auth.uid();
  delete from suggestions where user_id = auth.uid();
  update accounts set balance = null, balance_on = null where user_id = auth.uid();
end $$;

-- Needs elevated rights to remove the sign-in itself. It can only ever delete the caller.
create function public.delete_my_account() returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke execute on function public.apply_ops(jsonb), public.delete_my_records(), public.delete_my_account() from public, anon;
grant execute on function public.apply_ops(jsonb), public.delete_my_records(), public.delete_my_account() to authenticated;
