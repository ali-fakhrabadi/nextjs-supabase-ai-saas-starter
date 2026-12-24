"use client";

import type { ReactNode } from "react";

import type { FormState } from "@/app/orgs/actions";
import { Alert, Button } from "@/components/ui";
import { useFormAction } from "@/components/use-form-action";

/** A form bound to a server action that reports errors, messages and an optional invite link. */
export function ActionForm({
  action,
  submitLabel,
  pendingLabel = "Saving...",
  children,
  className = "space-y-4",
  testId,
  submitVariant,
  submitClassName,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  submitLabel: string;
  pendingLabel?: string;
  children?: ReactNode;
  className?: string;
  testId?: string;
  submitVariant?: "primary" | "secondary" | "danger";
  submitClassName?: string;
}) {
  const { state, pending, dispatch, onSubmit, formRef } = useFormAction(action);
  return (
    <form ref={formRef} action={dispatch} onSubmit={onSubmit} className={className} data-testid={testId}>
      {children}
      {state.error ? <Alert>{state.error}</Alert> : null}
      {state.message ? <Alert kind="success">{state.message}</Alert> : null}
      {state.inviteLink ? (
        <input readOnly value={state.inviteLink} aria-label="Invitation link" className="block w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs" />
      ) : null}
      <Button type="submit" variant={submitVariant} className={submitClassName} disabled={pending} aria-busy={pending}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
