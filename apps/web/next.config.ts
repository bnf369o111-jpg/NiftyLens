import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Proxy /api/market/* to the FastAPI service so the browser talks to one origin
  // (keeps HTTP-only session cookies first-party once auth lands).
  async rewrites() {
    const api = process.env.API_INTERNAL_URL ?? "http://localhost:8000";
    return [{ source: "/api/market/:path*", destination: `${api}/api/v1/:path*` }];
  },
};

export default nextConfig;
