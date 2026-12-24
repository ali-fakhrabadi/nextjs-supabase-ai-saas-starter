import { notFound } from "next/navigation";
import { z } from "zod";

import { deleteNote, summarizeNote } from "@/app/orgs/actions";
import { ActionForm } from "@/components/action-form";
import { Card } from "@/components/ui";
import { orgBillingStatus, requireMembership } from "@/lib/auth";
import { noteSummarySchema } from "@/lib/ai/summarize";

export const metadata = { title: "Note" };

export default async function NotePage({ params }: { params: Promise<{ orgId: string; noteId: string }> }) {
  const { orgId, noteId } = await params;
  if (!z.uuid().safeParse(noteId).success) notFound();
  const { supabase, user, role } = await requireMembership(orgId);
  const { data: note, error } = await supabase
    .from("notes")
    .select("id, author_id, title, body, summary, summarized_at")
    .eq("id", noteId)
    .eq("org_id", orgId)
    .maybeSingle();
  if (error) throw new Error(`note lookup failed: ${error.message}`);
  if (!note) notFound();
  const canDelete = note.author_id === user.id || role !== "member";
  const status = await orgBillingStatus(orgId);
  const summary = noteSummarySchema.safeParse(note.summary);

  return (
    <div className="grid gap-6 md:grid-cols-[1.3fr_1fr]">
      <Card>
        <h2 className="text-xl font-semibold">{note.title}</h2>
        <div className="mt-3 whitespace-pre-wrap text-slate-800">{note.body}</div>
        {canDelete ? (
          <ActionForm
            action={deleteNote.bind(null, orgId, noteId)}
            submitLabel="Delete note"
            pendingLabel="Deleting..."
            submitVariant="danger"
            className="mt-6 space-y-3"
          />
        ) : null}
      </Card>
      <Card>
        <h2 className="text-lg font-semibold">AI summary</h2>
        <p className="mb-3 text-sm text-slate-600" data-testid="ai-usage">
          {status.plan_id === "pro"
            ? `${status.ai_used_this_month} of ${status.ai_monthly_limit} AI requests used this month`
            : "AI summaries need the Pro plan."}
        </p>
        {summary.success ? (
          <div className="mb-4 space-y-2" data-testid="ai-summary">
            <p className="text-slate-800">{summary.data.summary}</p>
            {summary.data.action_items.length > 0 ? (
              <ul className="list-disc pl-5 text-slate-800">
                {summary.data.action_items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <ActionForm
          action={summarizeNote.bind(null, orgId, noteId)}
          submitLabel={summary.success ? "Summarize again" : "Summarize with AI"}
          pendingLabel="Summarizing..."
          testId="summarize-form"
        />
      </Card>
    </div>
  );
}
