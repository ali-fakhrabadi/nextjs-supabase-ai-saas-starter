"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from "react";

import type { FormState } from "@/app/orgs/actions";

/**
 * useActionState for a form that keeps what the user typed when the action reports an error.
 * React resets a form after every `action` call, so the action is dispatched from onSubmit and
 * the form is reset only after a success message. `action` still covers submits without JavaScript.
 */
export function useFormAction(action: (prev: FormState, formData: FormData) => Promise<FormState>) {
  const [state, dispatch, pending] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.message && !state.error) formRef.current?.reset();
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  };

  return { state, pending, dispatch, onSubmit, formRef };
}
