-- 测 FREE 水印: 跑 A; 测 PRO 无水印: 跑 B。(staging 测试号 a43a7667, DB 提权号无 Stripe 依赖)
-- A) → free
update subscriptions set tier = 'free', updated_at = now()
where user_id = 'a43a7667-bef3-4db3-a1e9-8a558332c977';

-- B) → pro
-- update subscriptions set tier = 'pro', updated_at = now()
-- where user_id = 'a43a7667-bef3-4db3-a1e9-8a558332c977';
