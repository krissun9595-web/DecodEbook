select tier, status, stripe_customer_id, stripe_subscription_id, current_period_start, current_period_end, updated_at
from subscriptions
where user_id = 'a43a7667-bef3-4db3-a1e9-8a558332c977';
