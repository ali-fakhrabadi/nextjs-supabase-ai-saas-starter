import { inviteMember, removeMember, revokeInvitation } from "@/app/orgs/actions";
import { ActionForm } from "@/components/action-form";
import { Card, Field } from "@/components/ui";
import { requireMembership } from "@/lib/auth";

export const metadata = { title: "Members" };

export default async function MembersPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { supabase, user, role } = await requireMembership(orgId);
  const canManage = role === "owner" || role === "admin";
  const isOwner = role === "owner";
  const { data: members, error: membersError } = await supabase.rpc("list_org_members", { p_org: orgId });
  if (membersError) throw new Error(`list_org_members failed: ${membersError.message}`);
  const { data: invitations, error: invitationsError } = canManage
    ? await supabase.from("invitations").select("id, email, role, expires_at").eq("org_id", orgId).is("accepted_at", null).order("created_at")
    : { data: [], error: null };
  if (invitationsError) throw new Error(`invitations lookup failed: ${invitationsError.message}`);

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card>
        <h2 className="mb-3 text-lg font-semibold">Members</h2>
        <ul className="divide-y divide-slate-200" data-testid="member-list">
          {(members ?? []).map((m: { user_id: string; email: string; role: string }) => (
            <li key={m.user_id} className="flex items-center justify-between py-2 text-sm">
              <span>
                {m.email} <span className="text-slate-600">· {m.role}</span>
              </span>
              {canManage && (m.role === "member" || (isOwner && m.role === "admin")) && m.user_id !== user.id ? (
                <ActionForm
                  action={removeMember.bind(null, orgId, m.user_id)}
                  submitLabel="Remove"
                  pendingLabel="Removing..."
                  submitVariant="danger"
                  submitClassName="px-2 py-1 text-xs"
                  className="space-y-2 text-right"
                />
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      {canManage ? (
        <Card>
          <h2 className="mb-3 text-lg font-semibold">Invite someone</h2>
          <ActionForm action={inviteMember.bind(null, orgId)} submitLabel="Create invitation">
            <Field label="E-mail" id="invite-email" name="email" type="email" required />
            <label htmlFor="invite-role" className="block text-sm font-medium text-slate-800">
              Role
              <select id="invite-role" name="role" className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2">
                <option value="member">Member</option>
                {isOwner ? <option value="admin">Admin</option> : null}
              </select>
            </label>
          </ActionForm>
          {invitations && invitations.length > 0 ? (
            <>
              <h3 className="mt-6 mb-2 font-medium">Pending invitations</h3>
              <ul className="divide-y divide-slate-200 text-sm">
                {invitations.map((i) => (
                  <li key={i.id} className="flex items-center justify-between py-2">
                    <span>
                      {i.email} <span className="text-slate-600">· {i.role}</span>
                    </span>
                    <ActionForm
                      action={revokeInvitation.bind(null, orgId, i.id)}
                      submitLabel="Revoke"
                      pendingLabel="Revoking..."
                      submitVariant="secondary"
                      submitClassName="px-2 py-1 text-xs"
                      className="space-y-2 text-right"
                    />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
