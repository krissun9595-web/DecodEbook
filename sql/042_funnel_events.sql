-- 042: anonymous acquisition-funnel events (landing_view / cta_click / auth_open /
-- auth_submit / signup_success), written ONLY by the worker's service role via /api/t.
-- RLS enabled with NO policies = clients can neither read nor write. Run on staging AND prod.
create table if not exists public.funnel_events (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event      text not null,
  anon_id    text,
  user_id    uuid,
  props      jsonb,
  country    text
);

alter table public.funnel_events enable row level security;

create index if not exists funnel_events_created_idx on public.funnel_events (created_at);
create index if not exists funnel_events_event_idx   on public.funnel_events (event, created_at);

select 'funnel_events ready' as status;
