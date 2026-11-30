import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";

/**
 * Route protection (Next 16 "proxy", formerly middleware). Uses the Prisma-free config: it only
 * verifies the session JWT. Unauthenticated visits to protected pages redirect to /login.
 */
const { auth } = NextAuth(authConfig);

export default auth;

export const config = {
  matcher: ["/account/:path*", "/dashboard/:path*"],
};
