import "server-only";

import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { z } from "zod";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export type OrgRole = "owner" | "admin" | "member";

const uuid = z.uuid();

// React's cache() keeps each result for one page render, so a layout and its page share one
// lookup. It never outlives the request and does nothing inside server actions.

/** The signed-in user, validated against GoTrue (not just decoded from the cookie). */
export const requireUser = cache(async () => {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (isAuthRetryableFetchError(error)) throw new Error("the auth service is not reachable");
  if (!user) redirect("/login");
  return { supabase, user };
});

const loadMembership = cache(async (orgId: string) => {
  const { supabase, user } = await requireUser();
  const { data, error } = await supabase
    .from("memberships")
    .select("role, organizations(name)")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();
  // A failed query says nothing about access: show an error, not "not found".
  if (error) throw new Error(`membership lookup failed: ${error.message}`);
  return { supabase, user, data };
});

/**
 * The caller's membership in an organization, read through RLS. A non-member gets a 404, so
 * organization ids cannot be probed.
 */
export async function requireMembership(orgId: string, roles?: OrgRole[]) {
  if (!uuid.safeParse(orgId).success) notFound();
  const { supabase, user, data } = await loadMembership(orgId);
  if (!data) notFound();
  const role = data.role as OrgRole;
  if (roles && !roles.includes(role)) notFound();
  const org = data.organizations as unknown as { name: string } | null;
  return { supabase, user, role, orgName: org?.name ?? "" };
}

/** Plan and AI usage of an organization the caller is a member of. */
export const orgBillingStatus = cache(async (orgId: string) => {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .rpc("org_billing_status", { p_org: orgId })
    .single<{ plan_id: string; plan_name: string; ai_monthly_limit: number; ai_used_this_month: number }>();
  if (error) throw new Error(`org_billing_status failed: ${error.message}`);
  return data;
});

export { safeNextPath } from "@/lib/paths";
