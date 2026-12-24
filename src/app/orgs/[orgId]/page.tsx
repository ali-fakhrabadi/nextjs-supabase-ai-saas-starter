import Link from "next/link";

import { createNote } from "@/app/orgs/actions";
import { ActionForm } from "@/components/action-form";
import { Card, Field, TextArea } from "@/components/ui";
import { requireMembership } from "@/lib/auth";

export const metadata = { title: "Notes" };

export default async function NotesPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { supabase } = await requireMembership(orgId);
  const { data: notes, error } = await supabase
    .from("notes")
    .select("id, title, created_at, summarized_at")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`notes lookup failed: ${error.message}`);

  return (
    <div className="grid gap-6 md:grid-cols-[1fr_1.2fr]">
      <Card>
        <h2 className="mb-3 text-lg font-semibold">Notes</h2>
        {notes.length > 0 ? (
          <ul className="divide-y divide-slate-200" data-testid="note-list">
            {notes.map((n) => (
              <li key={n.id} className="py-2">
                <Link href={`/orgs/${orgId}/notes/${n.id}`} className="font-medium text-brand-700 underline">
                  {n.title}
                </Link>
                <p className="text-xs text-slate-600">
                  {new Date(n.created_at).toISOString().slice(0, 10)}
                  {n.summarized_at ? " · summarized" : ""}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-slate-700">No notes yet.</p>
        )}
      </Card>
      <Card>
        <h2 className="mb-3 text-lg font-semibold">New note</h2>
        <ActionForm action={createNote.bind(null, orgId)} submitLabel="Save note">
          <Field label="Title" id="title" name="title" required maxLength={200} />
          <TextArea label="Note" id="body" name="body" rows={8} maxLength={20000} />
        </ActionForm>
      </Card>
    </div>
  );
}
