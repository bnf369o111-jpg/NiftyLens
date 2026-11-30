# Build context: repository root
FROM node:22-alpine AS deps
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY apps/web/prisma apps/web/prisma
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY apps/web apps/web
ARG API_INTERNAL_URL=http://api:8000
ENV API_INTERNAL_URL=$API_INTERNAL_URL
RUN pnpm --filter web build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production
# Listen on all interfaces (Docker sets HOSTNAME to the container id otherwise).
# PORT defaults to 3000; hosts such as Render inject their own.
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/prisma ./apps/web/prisma
EXPOSE 3000
# Apply pending migrations, then start
CMD ["sh", "-c", "npx prisma@6.19.3 migrate deploy --schema apps/web/prisma/schema.prisma && node apps/web/server.js"]
