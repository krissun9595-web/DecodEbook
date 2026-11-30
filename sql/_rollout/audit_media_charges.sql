-- Video charge audit: how many veo/seedance rows, amounts, usage ids (distinct = separate attempts).
-- Run on PROD.
select u.created_at, u.action, u.model, u.credits_cost, u.cost_cents, u.usage_id
from public.usage_logs u
join auth.users au on au.id = u.user_id
where au.email = 'tongtao.wang@gmail.com'
  and u.action in ('videoVeo','videoSeedance','videoSeedanceFast','videoPrompt')
  and u.created_at > now() - interval '8 hours'
order by u.created_at desc;
