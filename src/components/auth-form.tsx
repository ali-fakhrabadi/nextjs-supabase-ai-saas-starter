"use client";

import type { AuthFormState } from "@/app/(auth)/actions";
import { Alert, Button, Field } from "@/components/ui";
import { useFormAction } from "@/components/use-form-action";

export function AuthForm({
  action,
  submitLabel,
  next,
  fields = ["email", "password"],
  passwordAutoComplete,
}: {
  action: (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;
  submitLabel: string;
  next?: string;
  fields?: ("email" | "password")[];
  passwordAutoComplete?: "current-password" | "new-password";
}) {
  const { state, pending, dispatch, onSubmit, formRef } = useFormAction(action);
  return (
    <form ref={formRef} action={dispatch} onSubmit={onSubmit} className="space-y-4">
      {next ? <input type="hidden" name="next" value={next} /> : null}
      {fields.includes("email") ? <Field label="E-mail" id="email" name="email" type="email" autoComplete="email" required /> : null}
      {fields.includes("password") ? (
        <Field label="Password" id="password" name="password" type="password" autoComplete={passwordAutoComplete} minLength={10} required />
      ) : null}
      {state.error ? <Alert>{state.error}</Alert> : null}
      {state.message ? <Alert kind="info">{state.message}</Alert> : null}
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Please wait..." : submitLabel}
      </Button>
    </form>
  );
}
