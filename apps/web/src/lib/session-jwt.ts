import { SignJWT, jwtVerify, type JWTPayload } from "jose";

/**
 * The Auth.js session cookie is a plain HS256-signed JWT (instead of Auth.js' default encrypted JWE)
 * so FastAPI can verify it with the shared AUTH_SECRET. It carries no secrets: only id, email, name,
 * tier and a few flags. It is httpOnly, SameSite=Lax and Secure in production (Auth.js defaults).
 *
 * The cookie is named "authjs.session-token" over http and "__Secure-authjs.session-token" over https.
 */

export const JWT_ISSUER = "niftylens-web";
export const JWT_AUDIENCE = "niftylens-api";
export const JWT_ALG = "HS256";

function key(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return new TextEncoder().encode(secret);
}

const RESERVED = new Set(["iat", "exp", "nbf", "iss", "aud", "jti"]);

export async function encodeSessionJwt(token: Record<string, unknown>, maxAgeSeconds: number): Promise<string> {
  const claims: JWTPayload = {};
  for (const [k, v] of Object.entries(token)) if (!RESERVED.has(k) && v !== undefined) claims[k] = v;
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: JWT_ALG, typ: "JWT" })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + maxAgeSeconds)
    .sign(key());
}

export async function decodeSessionJwt(token: string | undefined): Promise<JWTPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(), { issuer: JWT_ISSUER, audience: JWT_AUDIENCE, algorithms: [JWT_ALG] });
    return payload;
  } catch {
    return null;
  }
}
