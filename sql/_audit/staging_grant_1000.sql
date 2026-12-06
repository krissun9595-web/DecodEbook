-- STAGING ONLY — corrected grant (add_bonus_credits writes BOTH the spendable
-- bonus_credits.balance AND its own ledger row; my earlier ledger-only insert was history-only)
DELETE FROM public.credit_ledger
WHERE user_id = 'a43a7667-bef3-4db3-a1e9-8a558332c977'
  AND type = 'bonus' AND reason = 'staging test grant 2026-12-05';

SELECT public.add_bonus_credits('a43a7667-bef3-4db3-a1e9-8a558332c977', 1000);

-- verify spendable bonus:
SELECT balance FROM public.bonus_credits
WHERE user_id = 'a43a7667-bef3-4db3-a1e9-8a558332c977';
