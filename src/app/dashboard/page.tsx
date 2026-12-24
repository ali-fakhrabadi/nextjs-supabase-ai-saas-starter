import Link from "next/link";
import { redirect } from "next/navigation";

import { Card } from "@/components/ui";
import { requireUser } from "@/lib/auth";

export const metadata = { title: "Dashboard" };

export default async function Dashboard() {
  const { supabase, user } = await requireUser();
  const { data: rows, error } = await supabase
    .from("memberships")
    .select("org_id, role, organizations(name)")
    .eq("user_id", user.id)
    .order("created_at");
  if (error) throw new Error(`memberships lookup failed: ${error.message}`);
  const orgs = rows.map((r) => ({ id: r.org_id, role: r.role, name: (r.organizations as unknown as { name: string } | null)?.name ?? "" }));
  if (orgs.length === 0) redirect("/orgs/new");
  if (orgs.length === 1) redirect(`/orgs/${orgs[0]!.id}`);
  return (
    <Card className="mx-auto max-w-lg">
      <h1 className="mb-4 text-2xl font-semibold">Your organizations</h1>
      <ul className="divide-y divide-slate-200">
        {orgs.map((o) => (
          <li key={o.id} className="flex items-center justify-between py-3">
            <Link href={`/orgs/${o.id}`} className="font-medium text-brand-700 underline">
              {o.name}
            </Link>
            <span className="text-sm text-slate-600">{o.role}</span>
          </li>
        ))}
      </ul>
      <Link href="/orgs/new" className="mt-4 inline-block text-sm text-brand-700 underline">
        New organization
      </Link>
    </Card>
  );
}
