import Link from "next/link";

const features = [
  { title: "Workspaces for teams", text: "Organizations with owner, admin and member roles, and e-mail invitations." },
  { title: "Isolated by Postgres", text: "Row Level Security keeps every organization's notes away from every other one." },
  { title: "AI summaries", text: "Turn long notes into a short summary and a list of action items." },
  { title: "Stripe billing", text: "Monthly Pro plan with Checkout and the customer portal, synced by signed webhooks." },
];

const plans = [
  { name: "Free", price: "$0", items: ["Unlimited notes", "Team members and invitations", "No AI summaries"] },
  { name: "Pro", price: "$19 / month", items: ["Everything in Free", "100 AI summaries per user each month", "Customer portal for invoices and cancellation"] },
];

export default function Home() {
  return (
    <div className="space-y-14">
      <section className="space-y-5 pt-6 text-center">
        <h1 className="text-4xl font-bold tracking-tight text-slate-950 sm:text-5xl">Team notes that summarize themselves</h1>
        <p className="mx-auto max-w-2xl text-lg text-slate-700">
          A multi-tenant SaaS starter built on Next.js, Supabase and Stripe, with a plan-gated AI feature and usage limits.
        </p>
        <div className="flex justify-center gap-3">
          <Link href="/signup" className="rounded-lg bg-brand-700 px-5 py-3 font-medium text-white hover:bg-brand-900">
            Create a free account
          </Link>
          <Link href="/login" className="rounded-lg border border-slate-300 bg-white px-5 py-3 font-medium text-slate-800 hover:bg-slate-100">
            Log in
          </Link>
        </div>
      </section>

      <section aria-labelledby="features" className="grid gap-4 sm:grid-cols-2">
        <h2 id="features" className="sr-only">
          Features
        </h2>
        {features.map((f) => (
          <div key={f.title} className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-semibold text-slate-950">{f.title}</h3>
            <p className="mt-1 text-slate-700">{f.text}</p>
          </div>
        ))}
      </section>

      <section aria-labelledby="pricing" className="space-y-4">
        <h2 id="pricing" className="text-center text-2xl font-semibold text-slate-950">
          Pricing
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {plans.map((p) => (
            <div key={p.name} className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="text-lg font-semibold text-slate-950">{p.name}</h3>
              <p className="mt-1 text-2xl font-bold text-brand-700">{p.price}</p>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-slate-700">
                {p.items.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p className="text-center text-sm text-slate-600">Demo project: payments run in Stripe test mode only.</p>
      </section>
    </div>
  );
}
