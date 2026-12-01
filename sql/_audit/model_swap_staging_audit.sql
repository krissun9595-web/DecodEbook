-- Part 3: chat implicit-cache check — the 2 fresh messages should show input_tokens ~193K
-- (stored TOTAL = cached+fresh) but credits_cost FAR below the cold 89 if the 10% cached
-- discount is firing on gemini-3.6-flash.
select created_at, action, model, credits_cost, cost_cents, input_tokens, output_tokens
from usage_logs
where action = 'chat'
  and created_at >= now() - interval '3 hours'
order by created_at desc
limit 10;
