-- 038 prod pre-flight: what is `subscriptions_user_id_key` on PROD, are there duplicate
-- user rows, and did any part of 038 already commit? Run on PROD, paste all results back.

-- 1. Every index on subscriptions (shape of the existing unique key)
select indexname, indexdef
  from pg_indexes
 where schemaname = 'public' and tablename = 'subscriptions';

-- 2. Constraints on subscriptions
select conname, pg_get_constraintdef(oid) as def
  from pg_constraint
 where conrelid = 'public.subscriptions'::regclass;

-- 3. Any users with more than one subscriptions row? (should be 0 if the unique key predates v2)
select count(*) as dup_users from (
  select user_id from public.subscriptions group by user_id having count(*) > 1
) d;

-- 4. Did 038 part A partially apply? (expected: both false — the failed batch rolled back whole)
select
  exists(select 1 from information_schema.columns
          where table_schema='public' and table_name='profiles' and column_name='free_carried_over') as part_a_column,
  exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname='public' and p.proname='carry_over_free_credits') as part_a_function;
