import Link from "next/link";

import { signOut } from "@/app/(auth)/actions";
import { requireMembership } from "@/lib/auth";

export default async function OrgLayout({ children, params }: { children: React.ReactNode; params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { supabase, user, role, orgName } = await requireMembership(orgId);
  const { data: status } = await supabase.rpc("org_billing_status", { p_org: orgId }).single<{ plan_name: string }>();
  const tabs = [
    { href: `/orgs/${orgId}`, label: "Notes" },
    { href: `/orgs/${orgId}/members`, label: "Members" },
    { href: `/orgs/${orgId}/billing`, label: "Billing" },
  ];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-950">{orgName}</h1>
          <p className="text-sm text-slate-600">
            {user.email} · {role} · <span data-testid="plan-badge">{status?.plan_name ?? "Free"}</span> plan
          </p>
        </div>
        <form action={signOut}>
          <button type="submit" className="text-sm text-slate-700 underline">
            Sign out
          </button>
        </form>
      </div>
      <nav className="flex gap-4 border-b border-slate-200" aria-label="Organization">
        {tabs.map((t) => (
          <Link key={t.href} href={t.href} className="-mb-px border-b-2 border-transparent px-1 pb-2 text-sm font-medium text-slate-700 hover:border-brand-600">
            {t.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
