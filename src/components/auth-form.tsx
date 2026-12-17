"use client";

import { useActionState } from "react";

import type { AuthFormState } from "@/app/(auth)/actions";
import { Alert, Button, Field } from "@/components/ui";

export function AuthForm({
  action,
  submitLabel,
  next,
  passwordAutoComplete,
}: {
  action: (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;
  submitLabel: string;
  next?: string;
  passwordAutoComplete: "current-password" | "new-password";
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-4">
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field label="E-mail" id="email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" id="password" name="password" type="password" autoComplete={passwordAutoComplete} minLength={10} required />
      {state.error ? <Alert>{state.error}</Alert> : null}
      {state.message ? <Alert kind="info">{state.message}</Alert> : null}
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Please wait..." : submitLabel}
      </Button>
    </form>
  );
}
