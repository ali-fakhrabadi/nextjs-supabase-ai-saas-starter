import Link from "next/link";

export default function NotFound() {
  return (
    <div className="space-y-3 text-center">
      <h1 className="text-2xl font-semibold">Not found</h1>
      <p className="text-slate-700">The page does not exist or you do not have access to it.</p>
      <Link href="/dashboard" className="text-brand-700 underline">
        Back to the dashboard
      </Link>
    </div>
  );
}
