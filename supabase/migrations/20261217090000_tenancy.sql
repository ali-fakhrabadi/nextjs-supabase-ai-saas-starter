-- Tenancy, billing and AI usage schema with Row Level Security.
--
-- Rules this migration follows:
--   * Every table in `public` has RLS enabled. Policies are written per command and per role.
--   * `anon` gets nothing except the public price list. `authenticated` gets only the columns
--     it needs (column-level grants), so a policy bug cannot widen what a user may change.
--   * Writes that must be atomic or that cross a trust boundary (creating an organization,
--     invitations, AI credits, Stripe sync) go through SECURITY DEFINER functions with a fixed
--     empty search_path and explicit checks.
--   * Helper functions used by policies live in the `private` schema, which PostgREST does not
--     expose.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create type public.org_role as enum ('owner', 'admin', 'member');

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table public.plans (
  id text primary key,
  name text not null,
  ai_requests_per_user_month integer not null check (ai_requests_per_user_month >= 0),
  ai_requests_per_minute integer not null check (ai_requests_per_minute >= 0),
  sort_order integer not null default 0
);

insert into public.plans (id, name, ai_requests_per_user_month, ai_requests_per_minute, sort_order)
values ('free', 'Free', 0, 0, 0), ('pro', 'Pro', 100, 5, 1);

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);

create table public.memberships (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null default 'member',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user_id_idx on public.memberships (user_id);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  role public.org_role not null default 'member' check (role <> 'owner'),
  token_hash text not null unique,
  invited_by uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index invitations_org_id_idx on public.invitations (org_id);

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  body text not null check (char_length(body) <= 20000),
  summary jsonb,
  summarized_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index notes_org_id_created_at_idx on public.notes (org_id, created_at desc);

create table public.billing_customers (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  stripe_customer_id text not null unique,
  created_at timestamptz not null default now()
);

create table public.subscriptions (
  id text primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  status text not null,
  plan_id text not null references public.plans (id),
  price_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  -- `created` of the Stripe event that last wrote this row; older events are ignored.
  stripe_event_created_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index subscriptions_org_id_idx on public.subscriptions (org_id);

create table public.stripe_events (
  id text primary key,
  type text not null,
  outcome text not null,
  received_at timestamptz not null default now()
);

create table public.ai_usage (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  feature text not null check (feature in ('note_summary')),
  status text not null default 'reserved' check (status in ('reserved', 'succeeded', 'failed')),
  prompt_tokens integer,
  completion_tokens integer,
  latency_ms integer,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index ai_usage_user_org_created_idx on public.ai_usage (user_id, org_id, created_at);

-- ---------------------------------------------------------------------------------------------
-- Policy helpers (private schema, not reachable through the REST API)
-- ---------------------------------------------------------------------------------------------

create function private.is_member(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = (select auth.uid())
  );
$$;

create function private.has_role(p_org uuid, p_roles public.org_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = (select auth.uid()) and m.role = any (p_roles)
  );
$$;

-- Effective plan of an organization: Pro while a Pro subscription is active or trialing.
create function private.org_plan(p_org uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.plan_id from public.subscriptions s
      where s.org_id = p_org and s.status in ('active', 'trialing')
      order by s.stripe_event_created_at desc limit 1),
    'free'
  );
$$;

revoke all on all functions in schema private from public;
grant execute on all functions in schema private to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Grants: start from nothing, then allow the minimum
-- ---------------------------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant select on public.plans to anon, authenticated;
grant select, delete on public.organizations to authenticated;
grant update (name) on public.organizations to authenticated;
grant select, delete on public.memberships to authenticated;
grant update (role) on public.memberships to authenticated;
grant select, delete on public.invitations to authenticated;
grant select, insert, delete on public.notes to authenticated;
grant update (title, body, updated_at) on public.notes to authenticated;
grant select on public.billing_customers to authenticated;
grant select on public.subscriptions to authenticated;
grant select on public.ai_usage to authenticated;
-- stripe_events: no grant to anon or authenticated at all.

-- ---------------------------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------------------------

alter table public.plans enable row level security;
alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.invitations enable row level security;
alter table public.notes enable row level security;
alter table public.billing_customers enable row level security;
alter table public.subscriptions enable row level security;
alter table public.stripe_events enable row level security;
alter table public.ai_usage enable row level security;

create policy "plans are public" on public.plans
  for select to anon, authenticated using (true);

-- organizations: created only through public.create_organization()
create policy "members read their organizations" on public.organizations
  for select to authenticated using ((select private.is_member(id)));
create policy "owners and admins rename" on public.organizations
  for update to authenticated
  using ((select private.has_role(id, '{owner,admin}')))
  with check ((select private.has_role(id, '{owner,admin}')));
create policy "owners delete" on public.organizations
  for delete to authenticated using ((select private.has_role(id, '{owner}')));

-- memberships: rows are added by create_organization() and accept_invitation()
create policy "members see co-members" on public.memberships
  for select to authenticated using ((select private.is_member(org_id)));
create policy "owners change other members' roles" on public.memberships
  for update to authenticated
  using ((select private.has_role(org_id, '{owner}')) and user_id <> (select auth.uid()))
  with check (role <> 'owner');
create policy "admins remove members, anyone leaves" on public.memberships
  for delete to authenticated
  using (
    role <> 'owner'
    and (user_id = (select auth.uid()) or (select private.has_role(org_id, '{owner,admin}')))
  );

-- invitations: created through public.create_invitation(), accepted through accept_invitation()
create policy "owners and admins see invitations" on public.invitations
  for select to authenticated using ((select private.has_role(org_id, '{owner,admin}')));
create policy "owners and admins revoke invitations" on public.invitations
  for delete to authenticated using ((select private.has_role(org_id, '{owner,admin}')));

-- notes: the tenant data
create policy "members read notes" on public.notes
  for select to authenticated using ((select private.is_member(org_id)));
create policy "members write their own notes" on public.notes
  for insert to authenticated
  with check ((select private.is_member(org_id)) and author_id = (select auth.uid()));
create policy "authors and admins edit notes" on public.notes
  for update to authenticated
  using (
    (select private.is_member(org_id))
    and (author_id = (select auth.uid()) or (select private.has_role(org_id, '{owner,admin}')))
  )
  with check ((select private.is_member(org_id)));
create policy "authors and admins delete notes" on public.notes
  for delete to authenticated
  using (
    (select private.is_member(org_id))
    and (author_id = (select auth.uid()) or (select private.has_role(org_id, '{owner,admin}')))
  );

-- billing: readable by members, written only by the Stripe webhook (service role)
create policy "members read billing customer" on public.billing_customers
  for select to authenticated using ((select private.is_member(org_id)));
create policy "members read subscriptions" on public.subscriptions
  for select to authenticated using ((select private.is_member(org_id)));

-- AI usage: each user sees their own rows, owners and admins see the organization's
create policy "own usage, or all for admins" on public.ai_usage
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.has_role(org_id, '{owner,admin}'))
  );

-- stripe_events: RLS on and no policy, so only the service role can touch it.

-- ---------------------------------------------------------------------------------------------
-- RPC functions (exposed through PostgREST, each with explicit checks)
-- ---------------------------------------------------------------------------------------------

-- Creates an organization and makes the caller its owner.
create function public.create_organization(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if (select count(*) from public.organizations o where o.created_by = v_uid) >= 10 then
    raise exception 'organization_limit_reached' using errcode = 'P0001';
  end if;
  insert into public.organizations (name, created_by) values (btrim(p_name), v_uid)
  returning id into v_org;
  insert into public.memberships (org_id, user_id, role) values (v_org, v_uid, 'owner');
  return v_org;
end;
$$;

-- Lists members with their e-mail address (auth.users is not exposed otherwise).
create function public.list_org_members(p_org uuid)
returns table (user_id uuid, email text, role public.org_role, joined_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, u.email::text, m.role, m.created_at
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.org_id = p_org and private.is_member(p_org)
  order by m.created_at;
$$;

-- Creates an invitation and returns the one-time token. Only its SHA-256 hash is stored.
create function public.create_invitation(p_org uuid, p_email text, p_role public.org_role default 'member')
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

-- Accepts an invitation. The caller's confirmed e-mail must match the invited address.
create function public.accept_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_inv public.invitations;
  v_email text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select lower(u.email) into v_email from auth.users u
  where u.id = v_uid and u.email_confirmed_at is not null;

  select * into v_inv from public.invitations i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  for update;

  if v_inv.id is null or v_inv.accepted_at is not null or v_inv.expires_at < now() then
    raise exception 'invitation_invalid' using errcode = 'P0002';
  end if;
  if v_email is null or v_email <> v_inv.email then
    raise exception 'invitation_email_mismatch' using errcode = '42501';
  end if;

  insert into public.memberships (org_id, user_id, role)
  values (v_inv.org_id, v_uid, v_inv.role)
  on conflict (org_id, user_id) do nothing;
  update public.invitations set accepted_at = now(), accepted_by = v_uid where id = v_inv.id;
  return v_inv.org_id;
end;
$$;

-- Current plan and the caller's AI usage in an organization.
create function public.org_billing_status(p_org uuid)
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
        and a.status <> 'failed' and a.created_at >= date_trunc('month', now()))
  from public.plans p
  where p.id = private.org_plan(p_org) and private.is_member(p_org);
$$;

-- Reserves one AI request for the caller. Plan gate, monthly per-user limit and per-minute burst
-- limit are checked under an advisory lock, so concurrent calls cannot overshoot the limit.
-- Errors use PostgREST's PTxxx codes, which become the matching HTTP status.
create function public.reserve_ai_request(p_org uuid, p_feature text)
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

-- Finishes a reserved AI request: stores the summary on success, releases the credit on failure.
create function public.complete_ai_request(
  p_usage_id bigint,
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
  where id = p_usage_id and user_id = auth.uid() and status = 'reserved'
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

-- Applies one Stripe subscription event exactly once. Called by the webhook with the service
-- role only. Returns 'applied', 'duplicate' or 'stale'.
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
  p_cancel_at_period_end boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  insert into public.stripe_events (id, type, outcome) values (p_event_id, p_event_type, 'applied')
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return 'duplicate';
  end if;

  insert into public.subscriptions as s (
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
    updated_at = now()
  where s.stripe_event_created_at <= excluded.stripe_event_created_at
    and s.org_id = excluded.org_id;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    update public.stripe_events set outcome = 'stale' where id = p_event_id;
    return 'stale';
  end if;
  return 'applied';
end;
$$;

-- Records a Stripe event that needs no state change, so redeliveries are still detected.
create function public.record_stripe_event(p_event_id text, p_event_type text, p_outcome text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  with ins as (
    insert into public.stripe_events (id, type, outcome) values (p_event_id, p_event_type, p_outcome)
    on conflict (id) do nothing
    returning 1
  )
  select exists (select 1 from ins);
$$;

revoke all on function
  public.create_organization(text),
  public.list_org_members(uuid),
  public.create_invitation(uuid, text, public.org_role),
  public.accept_invitation(text),
  public.org_billing_status(uuid),
  public.reserve_ai_request(uuid, text),
  public.complete_ai_request(bigint, uuid, boolean, jsonb, integer, integer, integer),
  public.apply_subscription_event(text, text, timestamptz, text, uuid, text, text, text, timestamptz, boolean),
  public.record_stripe_event(text, text, text)
from public, anon, authenticated;

grant execute on function
  public.create_organization(text),
  public.list_org_members(uuid),
  public.create_invitation(uuid, text, public.org_role),
  public.accept_invitation(text),
  public.org_billing_status(uuid),
  public.reserve_ai_request(uuid, text),
  public.complete_ai_request(bigint, uuid, boolean, jsonb, integer, integer, integer)
to authenticated;

grant execute on function
  public.apply_subscription_event(text, text, timestamptz, text, uuid, text, text, text, timestamptz, boolean),
  public.record_stripe_event(text, text, text)
to service_role;
