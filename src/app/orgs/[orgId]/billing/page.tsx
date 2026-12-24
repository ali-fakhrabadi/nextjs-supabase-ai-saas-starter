import { openBillingPortal, startCheckout } from "@/app/orgs/actions";
import { Alert, Button, Card } from "@/components/ui";
import { orgBillingStatus, requireMembership } from "@/lib/auth";
import { LIVE_SUBSCRIPTION_STATUSES } from "@/lib/stripe/checkout";

export const metadata = { title: "Billing" };

export default async function BillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<{ checkout?: string; portal?: string }>;
}) {
  const { orgId } = await params;
  const { checkout, portal } = await searchParams;
  const { supabase, role } = await requireMembership(orgId);
  const canManage = role === "owner" || role === "admin";
  const [status, { data: sub, error: subError }, { data: customer, error: customerError }] = await Promise.all([
    orgBillingStatus(orgId),
    supabase
      .from("subscriptions")
      .select("status, current_period_end, cancel_at_period_end")
      .eq("org_id", orgId)
      .order("stripe_event_created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from("billing_customers").select("org_id").eq("org_id", orgId).maybeSingle(),
  ]);
  const lookupError = subError ?? customerError;
  if (lookupError) throw new Error(`billing lookup failed: ${lookupError.message}`);
  // A subscription with a failed payment is fixed in the portal, not by buying a second one.
  const canUpgrade = status.plan_id !== "pro" && !(LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(sub?.status ?? "");

  return (
    <Card className="max-w-xl space-y-4">
      <h2 className="text-lg font-semibold">Billing</h2>
      {checkout === "success" ? (
        <Alert kind="success">Thanks! Your plan updates as soon as Stripe confirms the payment.</Alert>
      ) : null}
      {checkout === "cancelled" ? <Alert kind="info">Checkout was cancelled. Nothing was charged.</Alert> : null}
      {checkout === "failed" ? <Alert>Checkout could not be started. Nothing was charged. Try again in a moment.</Alert> : null}
      {checkout === "existing" ? (
        <Alert kind="info">This organization already has a subscription. Use &quot;Manage billing&quot; to change it or to fix a failed payment.</Alert>
      ) : null}
      {portal === "failed" ? <Alert>The billing portal could not be opened. Try again in a moment.</Alert> : null}
      <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
        <dt className="text-slate-600">Plan</dt>
        <dd className="font-medium" data-testid="billing-plan">
          {status.plan_name}
        </dd>
        <dt className="text-slate-600">AI requests</dt>
        <dd>{status.ai_monthly_limit ? `${status.ai_monthly_limit} per user each month` : "Not included"}</dd>
        {sub ? (
          <>
            <dt className="text-slate-600">Subscription</dt>
            <dd data-testid="subscription-status">
              {sub.status}
              {sub.cancel_at_period_end ? " (cancels at period end)" : ""}
            </dd>
            {sub.current_period_end ? (
              <>
                <dt className="text-slate-600">Current period ends</dt>
                <dd>{new Date(sub.current_period_end).toISOString().slice(0, 10)}</dd>
              </>
            ) : null}
          </>
        ) : null}
      </dl>
      {canManage ? (
        <div className="flex gap-3">
          {canUpgrade ? (
            <form action={startCheckout.bind(null, orgId)}>
              <Button type="submit">Upgrade to Pro</Button>
            </form>
          ) : null}
          {customer ? (
            <form action={openBillingPortal.bind(null, orgId)}>
              <Button type="submit" variant="secondary">
                Manage billing
              </Button>
            </form>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-slate-600">Only owners and admins can change the plan.</p>
      )}
    </Card>
  );
}
