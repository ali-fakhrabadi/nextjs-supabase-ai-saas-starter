-- A subscription that moves to a price the app does not sell must not keep its old plan.
--
-- Before, such an event was only logged, so an organization that switched from Pro to another
-- price stayed on Pro, and later events of that subscription (a cancellation too) were skipped.

-- The best plan among the active subscriptions, so a second subscription without a plan of ours
-- cannot hide a paid one.
create or replace function private.org_plan(p_org uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.plan_id from public.subscriptions s join public.plans p on p.id = s.plan_id
      where s.org_id = p_org and s.status in ('active', 'trialing')
      order by p.sort_order desc, s.stripe_event_created_at desc limit 1),
    'free'
  );
$$;

-- Applies one Stripe subscription event exactly once. Returns:
--   'applied'        the row now holds this state
--   'unknown_price'  p_plan_id is null: the app has no plan for this price. The state is stored
--                    with the free plan, and the event stays open, so it can be resent once the
--                    price is configured
--   'duplicate'      this event was already processed
--   'stale'          the stored state is newer, or the subscription belongs to another organization
--   'same_time'      the stored state has the same `created` second, so the order is unknown.
--                    Nothing is recorded: the caller reads the subscription from Stripe and calls
--                    again with p_authoritative = true.
create or replace function public.apply_subscription_event(
  p_event_id text,
  p_event_type text,
  p_event_created_at timestamptz,
  p_subscription_id text,
  p_org_id uuid,
  p_status text,
  p_plan_id text,
  p_price_id text,
  p_current_period_end timestamptz,
  p_cancel_at_period_end boolean,
  p_authoritative boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current public.subscriptions;
  v_plan text := p_plan_id;
  v_outcome text := 'applied';
begin
  -- Events of one subscription are handled one at a time, also before its row exists.
  perform pg_advisory_xact_lock(hashtextextended('stripe-subscription:' || p_subscription_id, 0));

  -- An event that was skipped earlier (unknown customer or price) may be redelivered.
  if exists (
    select 1 from public.stripe_events e
    where e.id = p_event_id and e.outcome not in ('unknown_customer', 'unknown_price')
  ) then
    return 'duplicate';
  end if;

  select * into v_current from public.subscriptions s where s.id = p_subscription_id for update;
  if v_current.id is not null then
    if v_current.org_id <> p_org_id or v_current.stripe_event_created_at > p_event_created_at then
      v_outcome := 'stale';
    elsif v_current.stripe_event_created_at = p_event_created_at and not p_authoritative then
      return 'same_time';
    end if;
  end if;

  if v_outcome <> 'stale' and v_plan is null then
    if v_current.price_id = p_price_id and v_current.plan_id <> 'free' then
      -- The customer did not change anything: the app sells the plan at a new price now, and
      -- this subscription still pays the old one. It keeps the plan it was bought with.
      v_plan := v_current.plan_id;
    else
      v_plan := 'free';
      v_outcome := 'unknown_price';
    end if;
  end if;

  insert into public.stripe_events as e (id, type, outcome) values (p_event_id, p_event_type, v_outcome)
  on conflict (id) do update set outcome = excluded.outcome, received_at = now()
    where e.outcome in ('unknown_customer', 'unknown_price');
  if not found then
    return 'duplicate';
  end if;
  if v_outcome = 'stale' then
    return v_outcome;
  end if;

  insert into public.subscriptions (
    id, org_id, status, plan_id, price_id, current_period_end, cancel_at_period_end,
    stripe_event_created_at, updated_at
  ) values (
    p_subscription_id, p_org_id, p_status, v_plan, p_price_id, p_current_period_end,
    p_cancel_at_period_end, p_event_created_at, now()
  )
  on conflict (id) do update set
    status = excluded.status,
    plan_id = excluded.plan_id,
    price_id = excluded.price_id,
    current_period_end = excluded.current_period_end,
    cancel_at_period_end = excluded.cancel_at_period_end,
    stripe_event_created_at = excluded.stripe_event_created_at,
    updated_at = now();
  return v_outcome;
end;
$$;
