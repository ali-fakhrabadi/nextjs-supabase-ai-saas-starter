import Link from "next/link";

import { acceptInvitation } from "@/app/orgs/actions";
import { ActionForm } from "@/components/action-form";
import { Card } from "@/components/ui";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata = { title: "Invitation" };

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return (
    <Card className="mx-auto max-w-md space-y-3">
      <h1 className="text-2xl font-semibold">Join an organization</h1>
      {user ? (
        <>
          <p className="text-slate-700">You are signed in as {user.email}. The invitation must have been sent to this address.</p>
          <ActionForm action={acceptInvitation.bind(null, token)} submitLabel="Accept invitation" pendingLabel="Joining..." />
        </>
      ) : (
        <p className="text-slate-700">
          <Link href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} className="text-brand-700 underline">
            Log in
          </Link>{" "}
          or{" "}
          <Link href="/signup" className="text-brand-700 underline">
            create an account
          </Link>{" "}
          with the invited e-mail address, then open this link again.
        </p>
      )}
    </Card>
  );
}
