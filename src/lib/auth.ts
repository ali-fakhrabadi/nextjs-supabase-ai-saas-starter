import "server-only";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export type OrgRole = "owner" | "admin" | "member";

const uuid = z.uuid();

/** The signed-in user, validated against GoTrue (not just decoded from the cookie). */
export async function requireUser() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  return { supabase, user };
}

/**
 * The caller's membership in an organization, read through RLS. A non-member gets a 404, so
 * organization ids cannot be probed.
 */
export async function requireMembership(orgId: string, roles?: OrgRole[]) {
  if (!uuid.safeParse(orgId).success) notFound();
  const { supabase, user } = await requireUser();
  const { data, error } = await supabase
    .from("memberships")
    .select("role, organizations(name)")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (error || !data) notFound();
  const role = data.role as OrgRole;
  if (roles && !roles.includes(role)) notFound();
  const org = data.organizations as unknown as { name: string } | null;
  return { supabase, user, role, orgName: org?.name ?? "" };
}

export { safeNextPath } from "@/lib/paths";
