import type { Metadata } from "next";
import Link from "next/link";

import { requestPasswordReset } from "@/app/(auth)/actions";
import { AuthForm } from "@/components/auth-form";
import { Card } from "@/components/ui";

export const metadata: Metadata = { title: "Forgot password" };

export default function ForgotPasswordPage() {
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="mb-1 text-2xl font-semibold">Forgot your password?</h1>
      <p className="mb-4 text-slate-700">Enter your e-mail address and we will send you a link to set a new one.</p>
      <AuthForm action={requestPasswordReset} submitLabel="Send link" fields={["email"]} />
      <p className="mt-4 text-sm">
        <Link href="/login" className="font-medium text-brand-700 underline">
          Back to log in
        </Link>
      </p>
    </Card>
  );
}
