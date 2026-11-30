import Link from "next/link";

export function AuthCard({ title, subtitle, children, footer }: { title: string; subtitle?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-sm flex-col justify-center px-4 py-10">
      <Link href="/" className="mb-6 text-center text-lg font-semibold tracking-tight">
        Nifty<span className="text-accent">Lens</span>
      </Link>
      <div className="rounded-2xl border border-line bg-panel p-6 shadow-xl">
        <h1 className="text-xl font-semibold text-fg">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
        <div className="mt-5">{children}</div>
      </div>
      {footer && <div className="mt-4 text-center text-sm text-muted">{footer}</div>}
    </div>
  );
}

export function Field({ label, hint, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: React.ReactNode }) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-xs font-medium text-muted">
        {label}
        {hint}
      </span>
      <input
        {...props}
        className="mt-1 w-full rounded-md border border-line bg-bg px-3 py-2 text-sm text-fg outline-none placeholder:text-muted/60 focus:border-accent focus:ring-1 focus:ring-accent"
      />
    </label>
  );
}

export function SubmitButton({ children, pending }: { children: React.ReactNode; pending?: boolean }) {
  return (
    <button type="submit" disabled={pending} className="w-full rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60">
      {pending ? "Please wait…" : children}
    </button>
  );
}

export function Notice({ kind, children }: { kind: "error" | "ok"; children: React.ReactNode }) {
  return (
    <p role={kind === "error" ? "alert" : "status"} className={`rounded-md px-3 py-2 text-sm ${kind === "error" ? "bg-down/10 text-down" : "bg-up/10 text-up"}`}>
      {children}
    </p>
  );
}
