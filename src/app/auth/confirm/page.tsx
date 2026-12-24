import type { Metadata } from "next";

import { confirmEmailLink } from "@/app/(auth)/actions";
import { ActionForm } from "@/components/action-form";
import { Card } from "@/components/ui";

export const metadata: Metadata = { title: "Confirm", robots: { index: false } };

/**
 * Target of the links in GoTrue's e-mails. The token is redeemed by a button, not by opening the
 * page, because mail scanners open links and would use up the one-time token.
 */
export default async function ConfirmPage({ searchParams }: { searchParams: Promise<{ token?: string; token_hash?: string; type?: string }> }) {
  const { token, token_hash: tokenHash, type } = await searchParams;
  const recovery = type === "recovery";
  return (
    <Card className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-semibold">{recovery ? "Reset your password" : "Confirm your e-mail"}</h1>
      <p className="text-slate-700">{recovery ? "Continue to choose a new password." : "One click and your account is ready."}</p>
      <ActionForm
        action={confirmEmailLink.bind(null, String(tokenHash ?? token ?? ""), String(type ?? ""))}
        submitLabel={recovery ? "Continue" : "Confirm e-mail"}
        pendingLabel="Checking..."
      />
    </Card>
  );
}
