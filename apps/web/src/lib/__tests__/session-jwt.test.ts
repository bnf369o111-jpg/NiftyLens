import { SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeSessionJwt, encodeSessionJwt } from "@/lib/session-jwt";

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret-at-least-32-bytes-long-xx";
});

describe("session jwt", () => {
  it("round-trips claims as an HS256 JWS FastAPI can read", async () => {
    const jwt = await encodeSessionJwt({ sub: "u1", tier: "PRO_ANNUAL", emailVerified: true, exp: 1, iat: 1 }, 3600);
    const header = JSON.parse(Buffer.from(jwt.split(".")[0], "base64url").toString());
    expect(header).toEqual({ alg: "HS256", typ: "JWT" });
    const claims = await decodeSessionJwt(jwt);
    expect(claims).toMatchObject({ sub: "u1", tier: "PRO_ANNUAL", iss: "niftylens-web", aud: "niftylens-api" });
    expect(claims!.exp! - claims!.iat!).toBe(3600); // caller-provided exp is ignored
  });

  it("rejects tokens signed with another key or for another audience", async () => {
    const other = await new SignJWT({ sub: "u1", tier: "ADMIN" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("niftylens-web")
      .setAudience("niftylens-api")
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("another-secret-another-secret-12345"));
    expect(await decodeSessionJwt(other)).toBeNull();

    const wrongAud = await new SignJWT({ sub: "u1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("niftylens-web")
      .setAudience("elsewhere")
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(process.env.AUTH_SECRET));
    expect(await decodeSessionJwt(wrongAud)).toBeNull();
    expect(await decodeSessionJwt(undefined)).toBeNull();
  });
});
