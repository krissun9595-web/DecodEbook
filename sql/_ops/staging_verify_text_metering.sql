-- STAGING Supabase (huswuszymdsourzmusgd). Run AFTER triggering, signed in as the test user:
--   (a) one BALANCED translate of a page   → deepseek via /api/llm/generate
--   (b) one PREMIUM/Gemini translate        → gemini text via /api/gemini proxy
-- Expect: one worker-written row per generation, credits_cost > 0, input/output tokens populated.
-- NO duplicate rows for the same generation (= no double-charge), NO credits_cost=0-only (= metered).

select cl.created_at, cl.action, cl.model, cl.credits_cost,
       cl.input_tokens, cl.output_tokens, cl.usage_id
from public.usage_logs cl
join auth.users u on u.id = cl.user_id
where u.email = 'krissun9595@gmail.com'
order by cl.created_at desc
limit 12;
