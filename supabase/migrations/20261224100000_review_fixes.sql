-- Fixes from the 2026-12-24 code review. Applied after 20261217090000_tenancy.sql.
--
--   1. New tables and functions start without any grant to anon or authenticated.
--   2. Policies look the caller's organizations up once per query instead of once per row.
--   3. Only owners create, invite or remove admins.
--   4. One rule for deleting users: content stays, an owner must delete the organization first.
--   5. AI requests are completed by the server only, and abandoned reservations expire.
--   6. Stripe events: a skipped event can be redelivered, and events of the same second are
--      settled with the current state from Stripe.

-- ---------------------------------------------------------------------------------------------
-- 1. Default privileges for everything later migrations create as this role
-- ---------------------------------------------------------------------------------------------

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
-- EXECUTE for PUBLIC is a built-in default, so it can only be revoked for all schemas at once.
alter default privileges revoke execute on functions from public;

-- ---------------------------------------------------------------------------------------------
-- 2. Policies: `= any (array(select ...))` runs the lookup once as an InitPlan
-- ---------------------------------------------------------------------------------------------

create function private.my_org_ids(p_roles public.org_role[] default '{owner,admin,member}')
returns setof uuid
language sql
stable
security definer
set search_path = ''
rows 10
as $$
  select m.org_id from public.memberships m
  where m.user_id = (select auth.uid()) and m.role = any (p_roles);
$$;

revoke all on function private.my_org_ids(public.org_role[]) from public;
grant execute on function private.my_org_ids(public.org_role[]) to authenticated, service_role;

alter policy "members read their organizations" on public.organizations
  using (id = any (array(select private.my_org_ids())));
alter policy "owners and admins rename" on public.organizations
  using (id = any (array(select private.my_org_ids('{owner,admin}'))))
  with check (id = any (array(select private.my_org_ids('{owner,admin}'))));
alter policy "owners delete" on public.organizations
  using (id = any (array(select private.my_org_ids('{owner}'))));

alter policy "members see co-members" on public.memberships
  using (org_id = any (array(select private.my_org_ids())));
alter policy "owners change other members' roles" on public.memberships
  using (org_id = any (array(select private.my_org_ids('{owner}'))) and user_id <> (select auth.uid()));

alter policy "owners and admins see invitations" on public.invitations
  using (org_id = any (array(select private.my_org_ids('{owner,admin}'))));
alter policy "owners and admins revoke invitations" on public.invitations
  using (org_id = any (array(select private.my_org_ids('{owner,admin}'))));

alter policy "members read notes" on public.notes
  using (org_id = any (array(select private.my_org_ids())));
alter policy "members write their own notes" on public.notes
  with check (org_id = any (array(select private.my_org_ids())) and author_id = (select auth.uid()));
alter policy "authors and admins edit notes" on public.notes
  using (
    (author_id = (select auth.uid()) and org_id = any (array(select private.my_org_ids())))
    or org_id = any (array(select private.my_org_ids('{owner,admin}')))
  )
  with check (org_id = any (array(select private.my_org_ids())));
alter policy "authors and admins delete notes" on public.notes
  using (
    (author_id = (select auth.uid()) and org_id = any (array(select private.my_org_ids())))
    or org_id = any (array(select private.my_org_ids('{owner,admin}')))
  );

alter policy "members read billing customer" on public.billing_customers
  using (org_id = any (array(select private.my_org_ids())));
alter policy "members read subscriptions" on public.subscriptions
  using (org_id = any (array(select private.my_org_ids())));
alter policy "own usage, or all for admins" on public.ai_usage
  using (user_id = (select auth.uid()) or org_id = any (array(select private.my_org_ids('{owner,admin}'))));

-- ---------------------------------------------------------------------------------------------
-- 3. Admins manage members; only owners decide who is an admin
-- ---------------------------------------------------------------------------------------------

drop policy "admins remove members, anyone leaves" on public.memberships;
create policy "owners remove anyone, admins remove members, anyone leaves" on public.memberships
  for delete to authenticated
  using (
    role <> 'owner'
    and (
      user_id = (select auth.uid())
      or org_id = any (array(select private.my_org_ids('{owner}')))
      or (role = 'member' and org_id = any (array(select private.my_org_ids('{admin}'))))
    )
  );

create or replace function public.create_invitation(p_org uuid, p_email text, p_role public.org_role default 'member')
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
  v_email text := lower(btrim(p_email));
begin
  if not private.has_role(p_org, '{owner,admin}') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_role = 'owner' then
    raise exception 'invalid_role' using errcode = '22023';
  end if;
  if p_role = 'admin' and not private.has_role(p_org, '{owner}') then
    raise exception 'owner_required' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.memberships m join auth.users u on u.id = m.user_id
    where m.org_id = p_org and lower(u.email) = v_email
  ) then
    raise exception 'already_member' using errcode = '23505';
  end if;
  insert into public.invitations (org_id, email, role, token_hash, invited_by)
  values (p_org, v_email, p_role, encode(extensions.digest(v_token, 'sha256'), 'hex'), auth.uid());
  return v_token;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Deleting a user
-- ---------------------------------------------------------------------------------------------

-- Notes belong to the organization, so they survive their author. `created_by` is history only.
alter table public.notes alter column author_id drop not null;
alter table public.notes drop constraint notes_author_id_fkey;
alter table public.notes add constraint notes_author_id_fkey
  foreign key (author_id) references auth.users (id) on delete set null;
create index notes_author_id_idx on public.notes (author_id);

alter table public.organizations alter column created_by drop not null;
alter table public.organizations drop constraint organizations_created_by_fkey;
alter table public.organizations add constraint organizations_created_by_fkey
  foreign key (created_by) references auth.users (id) on delete set null;
create index organizations_created_by_idx on public.organizations (created_by);

-- Without this check, deleting an owner would leave an organization (and its subscription)
-- that nobody can manage. Deleting the organization itself still removes every membership.
create function private.keep_organization_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.organizations o where o.id = old.org_id) then
    raise exception 'user_owns_organization' using
      errcode = '23503',
      hint = 'Delete the organization before deleting its owner.';
  end if;
  return old;
end;
$$;
revoke all on function private.keep_organization_owner() from public;

create trigger keep_organization_owner
  before delete on public.memberships
  for each row when (old.role = 'owner')
  execute function private.keep_organization_owner();

-- ---------------------------------------------------------------------------------------------
-- 5. AI credits
-- ---------------------------------------------------------------------------------------------

-- A reservation the server never completed (crash, restart) stops counting after 30 minutes.
-- That is twice the largest AI_TIMEOUT_MS the app accepts.
create function private.reservation_expired(p_status text, p_created_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_status = 'reserved' and p_created_at < now() - interval '30 minutes';
$$;
revoke all on function private.reservation_expired(text, timestamptz) from public;
grant execute on function private.reservation_expired(text, timestamptz) to service_role;

create or replace function public.org_billing_status(p_org uuid)
returns table (
  plan_id text,
  plan_name text,
  ai_monthly_limit integer,
  ai_used_this_month integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.ai_requests_per_user_month,
    (select count(*)::integer from public.ai_usage a
      where a.org_id = p_org and a.user_id = (select auth.uid())
        and a.status <> 'failed' and not private.reservation_expired(a.status, a.created_at)
        and a.created_at >= date_trunc('month', now()))
  from public.plans p
  where p.id = private.org_plan(p_org) and private.is_member(p_org);
$$;

create or replace function public.reserve_ai_request(p_org uuid, p_feature text)
returns table (usage_id bigint, used integer, monthly_limit integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_plan public.plans;
  v_used integer;
  v_recent integer;
  v_id bigint;
begin
  if v_uid is null or not private.is_member(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_plan from public.plans where id = private.org_plan(p_org);
  if v_plan.ai_requests_per_user_month = 0 then
    raise exception 'plan_required' using errcode = 'PT402';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || v_uid::text, 0));

  -- Close the caller's abandoned reservations, so a late completion cannot revive them.
  update public.ai_usage a set status = 'failed', completed_at = now()
  where a.org_id = p_org and a.user_id = v_uid
    and private.reservation_expired(a.status, a.created_at);

  select
    count(*) filter (where a.created_at >= date_trunc('month', now()) and a.status <> 'failed'),
    count(*) filter (where a.created_at >= now() - interval '1 minute')
  into v_used, v_recent
  from public.ai_usage a
  where a.org_id = p_org and a.user_id = v_uid
    and a.created_at >= least(date_trunc('month', now()), now() - interval '1 minute');

  if v_used >= v_plan.ai_requests_per_user_month then
    raise exception 'monthly_limit_reached' using errcode = 'PT429';
  end if;
  if v_recent >= v_plan.ai_requests_per_minute then
    raise exception 'rate_limited' using errcode = 'PT429';
  end if;

  insert into public.ai_usage (org_id, user_id, feature)
  values (p_org, v_uid, p_feature)
  returning id into v_id;
  return query select v_id, v_used + 1, v_plan.ai_requests_per_user_month;
end;
$$;

-- Members could call the old version themselves: write any text as the "AI summary" of a
-- colleague's note, or take a credit back while the model was still running. The new version
-- takes the user from the server and is granted to the service role only.
drop function public.complete_ai_request(bigint, uuid, boolean, jsonb, integer, integer, integer);

create function public.complete_ai_request(
  p_usage_id bigint,
  p_user_id uuid,
  p_note_id uuid,
  p_succeeded boolean,
  p_summary jsonb default null,
  p_prompt_tokens integer default null,
  p_completion_tokens integer default null,
  p_latency_ms integer default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_usage public.ai_usage;
begin
  select * into v_usage from public.ai_usage
  where id = p_usage_id and user_id = p_user_id and status = 'reserved'
  for update;
  if v_usage.id is null then
    raise exception 'usage_not_found' using errcode = 'P0002';
  end if;

  if p_succeeded then
    if p_summary is null or jsonb_typeof(p_summary) <> 'object' then
      raise exception 'invalid_summary' using errcode = '22023';
    end if;
    update public.notes n set summary = p_summary, summarized_at = now()
    where n.id = p_note_id and n.org_id = v_usage.org_id;
    if not found then
      raise exception 'note_not_found' using errcode = 'P0002';
    end if;
  end if;

  update public.ai_usage set
    status = case when p_succeeded then 'succeeded' else 'failed' end,
    prompt_tokens = p_prompt_tokens,
    completion_tokens = p_completion_tokens,
    latency_ms = p_latency_ms,
    completed_at = now()
  where id = p_usage_id;
end;
$$;

revoke all on function public.complete_ai_request(bigint, uuid, uuid, boolean, jsonb, integer, integer, integer)
from public, anon, authenticated;
grant execute on function public.complete_ai_request(bigint, uuid, uuid, boolean, jsonb, integer, integer, integer)
to service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. Stripe events
-- ---------------------------------------------------------------------------------------------

drop function public.apply_subscription_event(text, text, timestamptz, text, uuid, text, text, text, timestamptz, boolean);

-- Applies one Stripe subscription event exactly once. Returns:
--   'applied'    the row now holds this state
--   'duplicate'  this event was already processed
--   'stale'      the stored state is newer, or the subscription belongs to another organization
--   'same_time'  the stored state has the same `created` second, so the order is unknown.
--                Nothing is recorded: the caller reads the subscription from Stripe and calls
--                again with p_authoritative = true.
create function public.apply_subscription_event(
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
    p_subscription_id, p_org_id, p_status, p_plan_id, p_price_id, p_current_period_end,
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

revoke all on function public.apply_subscription_event(text, text, timestamptz, text, uuid, text, text, text, timestamptz, boolean, boolean)
from public, anon, authenticated;
grant execute on function public.apply_subscription_event(text, text, timestamptz, text, uuid, text, text, text, timestamptz, boolean, boolean)
to service_role;

-- Returns true when the outcome was recorded now. A skipped event stays open for redelivery.
create or replace function public.record_stripe_event(p_event_id text, p_event_type text, p_outcome text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.stripe_events as e (id, type, outcome) values (p_event_id, p_event_type, p_outcome)
  on conflict (id) do update set outcome = excluded.outcome, received_at = now()
    where e.outcome in ('unknown_customer', 'unknown_price');
  return found;
end;
$$;
