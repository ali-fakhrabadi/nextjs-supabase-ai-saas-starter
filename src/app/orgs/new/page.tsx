import { createOrganization } from "@/app/orgs/actions";
import { ActionForm } from "@/components/action-form";
import { Card, Field } from "@/components/ui";
import { requireUser } from "@/lib/auth";

export const metadata = { title: "New organization" };

export default async function NewOrganization() {
  await requireUser();
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="mb-1 text-2xl font-semibold">Create an organization</h1>
      <p className="mb-4 text-slate-700">Notes, members and billing belong to an organization.</p>
      <ActionForm action={createOrganization} submitLabel="Create organization" pendingLabel="Creating...">
        <Field label="Organization name" id="name" name="name" required minLength={2} maxLength={80} />
      </ActionForm>
    </Card>
  );
}
