import type { Metadata } from "next";
import Link from "next/link";

import { resetPassword } from "@/app/(auth)/actions";
import { AuthForm } from "@/components/auth-form";
import { Card } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { openedByEmailLink } from "@/lib/recovery";

export const metadata: Metadata = { title: "New password" };

export default async function ResetPasswordPage() {
  const { supabase, user } = await requireUser();
  const { data } = await supabase.auth.getClaims();
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="mb-1 text-2xl font-semibold">Choose a new password</h1>
      {openedByEmailLink(data?.claims.amr) ? (
        <>
          <p className="mb-4 text-slate-700">For {user.email}. Other devices will be signed out.</p>
          <AuthForm action={resetPassword} submitLabel="Save password" fields={["password"]} passwordAutoComplete="new-password" />
        </>
      ) : (
        <p className="text-slate-700">
          This page works for 15 minutes after opening the link in the e-mail.{" "}
          <Link href="/forgot-password" className="font-medium text-brand-700 underline">
            Request a new link
          </Link>
        </p>
      )}
    </Card>
  );
}
