import type { Metadata } from "next";
import Link from "next/link";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: "NoteFlow AI", template: "%s · NoteFlow AI" },
  description: "Team notes with AI summaries. A multi-tenant SaaS starter on Next.js, Supabase and Stripe.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <header className="border-b border-slate-200 bg-white">
          <nav className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3" aria-label="Main">
            <Link href="/" className="text-lg font-semibold text-brand-900">
              NoteFlow <span className="text-brand-700">AI</span>
            </Link>
            <div className="flex items-center gap-4 text-sm">
              <Link href="/dashboard" className="text-slate-700 hover:text-slate-950">
                Dashboard
              </Link>
              <Link href="/#pricing" className="text-slate-700 hover:text-slate-950">
                Pricing
              </Link>
            </div>
          </nav>
        </header>
        <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
