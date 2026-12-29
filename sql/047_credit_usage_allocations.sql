-- DecodEbook 047 · 第二批，只建兼容结构。此文件不会启用扣减或回填历史。
-- 046 核对通过后再运行。047b 在 048、049 和历史起点审查后单独启用。
begin;
set local lock_timeout='5s';
do $$
begin
  if to_regclass('public.billing_events') is null then raise exception 'Run 046 first'; end if;
  if to_regclass('public.credit_usage_allocations') is not null and
      obj_description(to_regclass('public.credit_usage_allocations'),'pg_class') is distinct from 'DecodEbook credit allocations v047' then
    raise exception 'Inspect the existing credit_usage_allocations table';
  end if;
end $$;

create table if not exists public.credit_usage_allocations (
  usage_log_id bigint primary key references public.usage_logs(id) on delete cascade,
  usage_id uuid,
  user_id uuid not null references auth.users(id) on delete cascade,
  stripe_subscription_id text,
  period_start timestamptz not null,
  tier text not null check (tier in ('free','plus','pro')),
  cost integer not null check (cost>0),
  allowance_used integer not null check (allowance_used>=0),
  bonus_used integer not null check (bonus_used>=0),
  pack_used integer not null check (pack_used>=0),
  uncovered integer not null default 0 check (uncovered>=0),
  created_at timestamptz not null default now(),
  check (cost::bigint = allowance_used::bigint + bonus_used + pack_used + uncovered)
);
comment on table public.credit_usage_allocations is 'DecodEbook credit allocations v047';
alter table public.credit_usage_allocations enable row level security;
revoke all on public.credit_usage_allocations from public, anon, authenticated, service_role;
grant select on public.credit_usage_allocations to service_role;
create unique index if not exists credit_allocation_usage_once on public.credit_usage_allocations(usage_id)
  where usage_id is not null;
create index if not exists credit_allocation_period on public.credit_usage_allocations(user_id,period_start,stripe_subscription_id)
  include(allowance_used);
create index if not exists credit_allocation_exceptions on public.credit_usage_allocations(user_id,created_at)
  where uncovered>0;
notify pgrst,'reload schema';
commit;

select '047' as migration, (select relrowsecurity from pg_class where oid='public.credit_usage_allocations'::regclass) as private_table,
  not has_table_privilege('authenticated','public.credit_usage_allocations','select') as user_access_blocked,
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass
    and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A')) as active_wallet_triggers;
