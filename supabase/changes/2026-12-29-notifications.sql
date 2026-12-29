-- For projects created before 29 December 2026. Safe to run twice. Adds to the alerts table and removes nothing.
alter table public.alerts add column if not exists dismissed_at timestamptz; -- set when the user deletes a notification
alter table public.alerts alter column category_id drop not null;            -- empty means the whole month's budget
notify pgrst, 'reload schema';
