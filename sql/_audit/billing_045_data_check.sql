-- 模板仅含合成 UUID。对照单个账号时，请在临时副本填入已获授权的测试 UUID，勿提交填好的副本。
-- DecodEbook · 已安装 045 后的只读筛查。先核对结构，优先在 Staging 运行。
-- 默认仅查询示例 UUID，空结果不能用作已核验的证据。全环境检查需将 target_user 值改成 null::uuid。
-- 只返回汇总，不暴露邮箱、用户 ID、支付 ID、账单地址或消息内容。
-- 数据量大时先按用户缩小范围。此查询不联系 Stripe，也看不到浏览器内尚未同步的记录。
-- 除范围和单位外，指标均为复核线索。多项可以命中同一用户，不要相加或据此补发、扣回。
with params as (
  select '00000000-0000-4000-8000-000000000045'::uuid as target_user
), subs as (
  select s.user_id, s.stripe_subscription_id, s.stripe_price_id, s.status, s.tier, s.cancel_at_period_end,
         s.current_period_start, s.current_period_end, s.pack_credits_balance, s.pack_credits_purchased
  from public.subscriptions s cross join params p
  where p.target_user is null or s.user_id = p.target_user
), orders as (
  select o.user_id, o.stripe_subscription_id, o.kind, o.status, o.period_start,
         o.period_end, o.paid_at, o.applied_at, o.payment_intent_id, o.schedule_id
  from public.plan_change_orders o cross join params p
  where p.target_user is null or o.user_id = p.target_user
), packs as (
  select x.user_id, x.stripe_session_id, x.stripe_payment_intent, x.refunded, x.fulfilled_at
  from public.credit_pack_purchases x cross join params p
  where p.target_user is null or x.user_id = p.target_user
), receipts as (
  select l.user_id, l.created_at, l.type, l.delta, l.reason
  from public.credit_ledger l cross join params p
  where (p.target_user is null or l.user_id = p.target_user)
    and (l.type in ('subscription','refund') or (l.type in ('bonus','earn','purchase') and l.delta > 0))
), receipt_totals as (
  select user_id, count(*) as receipt_count, count(*) filter (where type='subscription') as sub_receipts,
         count(*) filter (where type='refund' and delta < 0 and reason='Credit pack refunded') as pack_debits
  from receipts group by user_id
), inbox as (
  select r.user_id, r.receipt_count, r.sub_receipts,
         coalesce((select count(*) from jsonb_array_elements(
               case when jsonb_typeof(n.items)='array' then n.items else '[]'::jsonb end) a
               where a->>'id' like 'acct-%'),0) as cached_account_items,
         coalesce((select count(*) from unnest(n.cleared_ids) c where c like 'acct-%'),0) as cleared_ids
  from receipt_totals r left join public.user_notifications n on n.user_id=r.user_id
), cycle_candidates as (
  -- 每个当前 Pro 订阅只取一次。重复升降档、有退款、调整期末或付款延迟时需独立查证。
  select s.user_id, s.current_period_start, min(o.applied_at) as changed_at
  from subs s join orders o on o.user_id=s.user_id and o.stripe_subscription_id=s.stripe_subscription_id
     and o.period_start=s.current_period_start and o.period_end=s.current_period_end
  where s.tier='pro' and s.status='active' and o.kind='upgrade_pro' and o.status='applied'
    and s.current_period_start<=now() and now()<s.current_period_end
    and o.applied_at>=s.current_period_start and o.applied_at<s.current_period_end and o.applied_at<=now()
  group by s.user_id,s.current_period_start
), usage_before_upgrade as (
  select c.user_id, coalesce(sum(u.credits_cost),0) as used
  from cycle_candidates c left join public.usage_logs u on u.user_id=c.user_id
    and u.created_at>=c.current_period_start and u.created_at<c.changed_at
    and u.action is distinct from 'creditCarryover' and u.credits_cost>0
  group by c.user_id
), payment_refs as (
  select stripe_payment_intent as pi from packs where nullif(stripe_payment_intent,'') is not null
  union all
  select payment_intent_id from orders where nullif(payment_intent_id,'') is not null
), refund_counts as (
  select user_id, count(*) filter (where refunded) as marked from packs group by user_id
), checks(metric,unit,n) as (
  select '01 subscription_rows', 'rows', count(*) from subs
  union all select '02 duplicate_subscription_ids', 'ids', count(*) from (
    select stripe_subscription_id from subs where stripe_subscription_id is not null
    group by stripe_subscription_id having count(*)>1) d
  union all select '03 paid_tier_missing_profile_or_carryover_flag', 'rows', count(*)
    from subs s left join public.profiles p on p.id=s.user_id
    where s.tier in ('plus','pro') and s.status in ('active','trialing')
      and s.stripe_subscription_id is not null and p.free_carried_over is not true
  union all select '04 paid_tier_missing_or_invalid_period', 'rows', count(*) from subs
    where status in ('active','trialing') and tier in ('plus','pro') and stripe_subscription_id is not null
      and (current_period_start is null or current_period_end is null or current_period_start>=current_period_end)
  union all select '05 paid_order_over_1h_or_time_unknown', 'orders', count(*) from orders
    where status='paid' and (paid_at is null or paid_at < now()-interval '1 hour')
  union all select '06 refund_required', 'orders', count(*) from orders where status='refund_required'
  union all select '07 applied_downgrade_in_next_cycle_check_schedule', 'users', count(distinct s.user_id)
    from subs s join orders o on o.user_id=s.user_id and o.stripe_subscription_id=s.stripe_subscription_id
    where o.kind='downgrade_plus' and o.status='applied' and o.schedule_id is not null
      and s.current_period_start=o.period_end
  union all select '08 active_current_cycle_applied_upgrade', 'users', count(*) from cycle_candidates
  union all select '09 usage_over_1000_before_applied_at', 'users', count(*) from usage_before_upgrade where used>1000
  -- 仅表示升档当时的可疑差值。applied_at 可能晚于实际切换，旧账没有每笔资金来源。
  union all select '10 approximate_gap_at_switch_not_compensation', 'credits',
    coalesce(sum(least(4000,greatest(0,used-1000))),0) from usage_before_upgrade
  union all select '11 invalid_pack_totals', 'rows', count(*) from subs
    where pack_credits_balance<0 or pack_credits_purchased<0 or pack_credits_balance>pack_credits_purchased
       or pack_credits_balance is null or pack_credits_purchased is null
  union all select '12 unclaimed_pack', 'rows', count(*) from packs where fulfilled_at is null
  union all select '13 duplicate_payment_intent_references', 'ids', count(*) from (
    select pi from payment_refs group by pi having count(*)>1) d
  union all select '14 duplicate_pack_session_ids', 'ids', count(*) from (
    select stripe_session_id from packs where stripe_session_id is not null group by stripe_session_id having count(*)>1) d
  union all select '15 pack_refund_mark_count_differs_from_debit_count', 'users', count(*)
    from refund_counts f full join receipt_totals r using(user_id) where coalesce(f.marked,0)<>coalesce(r.pack_debits,0)
  union all select '16 zero_delta_refund_check_classification', 'rows', count(*) from receipts where type='refund' and delta=0
  union all select '17 subscription_ledger_receipts', 'rows', count(*) from receipts where type='subscription'
  union all select '18 multiple_receipts_same_timestamp', 'groups', count(*) from (
    select user_id,created_at from receipts group by user_id,created_at having count(*)>1) d
  union all select '19 more_than_30_eligible_receipts', 'users', count(*) from inbox where receipt_count>30
  union all select '20 subscription_receipts_but_no_cloud_account_cache_or_clear', 'users', count(*) from inbox
    where sub_receipts>0 and cached_account_items=0 and cleared_ids=0
  union all select '21 accounts_with_cleared_ledger_ids', 'users', count(*) from inbox where cleared_ids>0
  -- 以下为基准数，供切换前后做同账号对照。22 对应 Staging 的历史 Plus 价格。
  union all select '22 old_plus_price_labeled_pro_staging', 'rows', count(*) from subs
    where tier='pro' and stripe_price_id='price_1TgRkHFqmNp5yslBaez0dGoc'
  union all select '23 active_plus', 'rows', count(*) from subs where tier='plus' and status in ('active','trialing')
  union all select '24 active_pro', 'rows', count(*) from subs where tier='pro' and status in ('active','trialing')
  union all select '25 stop_at_period_end', 'rows', count(*) from subs where cancel_at_period_end
  union all select '26 pack_balance', 'credits', coalesce(sum(pack_credits_balance),0) from subs
  union all select '27 pack_purchase_total', 'credits', coalesce(sum(pack_credits_purchased),0) from subs
  union all select '28 bonus_balance', 'credits', coalesce(sum(b.balance),0)
    from public.bonus_credits b cross join params p where p.target_user is null or b.user_id=p.target_user
  union all select '29 raw_period_usage_all_sources', 'credits', coalesce(sum(u.credits_cost),0)
    from subs s join public.usage_logs u on s.user_id=u.user_id and u.created_at>=s.current_period_start
      and u.created_at<coalesce(s.current_period_end,now()) and u.action is distinct from 'creditCarryover'
  union all select '30 active_holds', 'rows', count(*) from public.credit_reservations r cross join params p
    where r.expires_at>now() and (p.target_user is null or r.user_id=p.target_user)
)
select metric,unit,n from checks order by metric;
