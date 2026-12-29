-- Pilot metrics from the PRD. Run in the Supabase SQL editor. Results are totals only, never one person's records.

-- Counted spending per user and month, using the same rules as the app.
with spend as (
  select user_id, to_char(date, 'YYYY-MM') as month,
    sum(case when held or status <> 'settled' or currency <> 'INR' then 0
             when kind in ('expense','emi') then coalesce(my_share, amount)
             when kind = 'refund' then -coalesce(my_share, amount) else 0 end) as spent
  from transactions group by 1, 2
), months as (
  select p.user_id, p.month, p.original_total, p.complete_at, coalesce(s.spent, 0) as spent
  from month_plans p left join spend s using (user_id, month)
  where p.month < to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM') and p.original_total > 0
    and (p.copied or p.created_at < to_date(p.month || '-08', 'YYYY-MM-DD')) -- set at the start of the month
)
-- North star. "Enough data" here means the user confirmed the month is complete, or is already over.
-- Users with full statement coverage who did not confirm show as "not enough data": a stricter count than the app.
select month,
  count(*) filter (where complete_at is not null or spent > original_total) as users_with_enough_data,
  count(*) filter (where complete_at is null and spent <= original_total) as users_left_out,
  round(100.0 * count(*) filter (where complete_at is not null and spent <= original_total)
    / nullif(count(*) filter (where complete_at is not null or spent > original_total), 0), 1) as percent_within_budget
from months group by month order by month;

-- Activation: an expense and a category budget within 7 days of joining (target 50%).
select count(*) as users, round(100.0 * count(*) filter (where
    exists (select 1 from transactions t where t.user_id = u.id and t.created_at < u.created_at + interval '7 days')
    and exists (select 1 from budgets b where b.user_id = u.id and b.current_amount > 0 and b.created_at < u.created_at + interval '7 days')) / nullif(count(*), 0), 1) as percent_activated
from auth.users u where u.created_at < now() - interval '7 days';

-- Response to warnings: acted on within 48 hours.
select round(100.0 * count(*) filter (where acted_at <= created_at + interval '48 hours') / nullif(count(*), 0), 1) as percent_acted_on
from alerts where not superseded and created_at < now() - interval '48 hours';
