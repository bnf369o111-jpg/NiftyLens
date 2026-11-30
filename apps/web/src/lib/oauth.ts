/** OAuth providers NiftyLens knows about. Each is enabled only when its AUTH_<ID>_ID/SECRET env vars are set. */
export const OAUTH_PROVIDER_META: Record<string, { label: string; env: string }> = {
  google: { label: "Google", env: "AUTH_GOOGLE" },
  github: { label: "GitHub", env: "AUTH_GITHUB" },
  apple: { label: "Apple", env: "AUTH_APPLE" },
  twitter: { label: "X", env: "AUTH_TWITTER" },
};

export function enabledOAuthProviders(): string[] {
  return Object.entries(OAUTH_PROVIDER_META)
    .filter(([, m]) => process.env[`${m.env}_ID`] && process.env[`${m.env}_SECRET`])
    .map(([id]) => id);
}
