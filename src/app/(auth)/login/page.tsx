import type { Metadata } from "next";
import Link from "next/link";

import { signIn } from "@/app/(auth)/actions";
import { AuthForm } from "@/components/auth-form";
import { Card } from "@/components/ui";
import { safeNextPath } from "@/lib/auth";

export const metadata: Metadata = { title: "Log in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="mb-4 text-2xl font-semibold">Log in</h1>
      <AuthForm action={signIn} submitLabel="Log in" next={safeNextPath(next)} passwordAutoComplete="current-password" />
      <p className="mt-4 text-sm">
        <Link href="/forgot-password" className="font-medium text-brand-700 underline">
          Forgot your password?
        </Link>
      </p>
      <p className="mt-2 text-sm text-slate-700">
        No account yet?{" "}
        <Link href="/signup" className="font-medium text-brand-700 underline">
          Sign up
        </Link>
      </p>
    </Card>
  );
}
