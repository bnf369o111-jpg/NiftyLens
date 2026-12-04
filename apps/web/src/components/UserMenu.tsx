import Link from "next/link";
import { auth } from "@/auth";
import { isPro } from "@/lib/plans";

export async function UserMenu() {
  const session = await auth();
  if (!session?.user) {
    return (
      <div className="ml-auto flex items-center gap-3 text-sm">
        <Link href="/login" className="text-muted hover:text-fg">Sign in</Link>
        <Link href="/signup" className="rounded-md border border-accent/50 px-2.5 py-0.5 text-xs font-medium text-accent hover:bg-accent/10">Sign up free</Link>
      </div>
    );
  }
  const pro = isPro(session.user.tier);
  return (
    <div className="ml-auto flex items-center gap-3 text-sm">
      {!pro && (
        <Link href="/pricing" className="hidden rounded-md border border-accent/60 px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/10 sm:inline-block">
          Upgrade
        </Link>
      )}
      <Link href="/account" className="flex items-center gap-2 text-muted hover:text-fg">
        <span className="max-w-[9rem] truncate">{session.user.name ?? session.user.email}</span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${pro ? "bg-accent/15 text-accent" : "bg-panel-2 text-muted"}`}>
          {session.user.tier === "ADMIN" ? "Admin" : pro ? "Pro" : "Free"}
        </span>
      </Link>
    </div>
  );
}
