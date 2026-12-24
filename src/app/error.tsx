"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition } from "react";

import { Button } from "@/components/ui";

/** Shown when a page or action throws. Next.js logs the details on the server under the digest. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <div className="space-y-3 text-center" role="alert">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="text-slate-700">A service did not respond as expected. Try again in a moment.</p>
      {error.digest ? <p className="text-xs text-slate-600">Error code: {error.digest}</p> : null}
      <Button type="button" onClick={retry}>
        Try again
      </Button>
      <p>
        <Link href="/dashboard" className="text-brand-700 underline">
          Back to the dashboard
        </Link>
      </p>
    </div>
  );
}
