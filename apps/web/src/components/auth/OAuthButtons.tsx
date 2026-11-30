import { oauthSignInAction } from "@/lib/auth-actions";
import { OAUTH_PROVIDER_META } from "@/lib/oauth";

export function OAuthButtons({ providers, callbackUrl }: { providers: string[]; callbackUrl?: string }) {
  if (providers.length === 0) return null;
  return (
    <>
      <div className="grid gap-2">
        {providers.map((id) => (
          <form key={id} action={oauthSignInAction}>
            <input type="hidden" name="provider" value={id} />
            {callbackUrl && <input type="hidden" name="callbackUrl" value={callbackUrl} />}
            <button type="submit" className="flex w-full items-center justify-center gap-2 rounded-md border border-line bg-panel-2 px-4 py-2 text-sm font-medium text-fg hover:border-muted">
              Continue with {OAUTH_PROVIDER_META[id]?.label ?? id}
            </button>
          </form>
        ))}
      </div>
      <div className="my-5 flex items-center gap-3 text-xs text-muted">
        <span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" />
      </div>
    </>
  );
}
