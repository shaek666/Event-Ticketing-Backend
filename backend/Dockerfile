# syntax=docker/dockerfile:1
# Build context: the repository root (see docker-compose.yml).
# Debian slim, not alpine: argon2 ships prebuilt glibc binaries and Prisma's engines target glibc.

FROM node:24-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@11.27.0 \
  && npm cache clean --force
WORKDIR /app

# Full dependency tree, Prisma client and the compiled API. Also the image for the one-shot
# `migrate` and `seed` services, which need the Prisma CLI and tsx (dev dependencies).
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
# postinstall runs `prisma generate`, which needs only the schema and the Prisma config. The
# migrations and the seed are copied after the install, so changing them keeps this layer cached.
COPY backend/prisma/schema.prisma backend/prisma/
COPY backend/prisma.config.ts backend/
RUN pnpm install --frozen-lockfile --filter backend
# pnpm-workspace.yaml skips the engines' install script, so fetch the schema engine now while the
# build is root, instead of at `migrate deploy` time as the unprivileged user.
RUN cd backend && node_modules/.bin/prisma version
COPY backend/prisma backend/prisma
COPY backend/tsconfig.json backend/tsconfig.build.json backend/nest-cli.json backend/
COPY backend/src backend/src
COPY backend/scripts backend/scripts
RUN pnpm --filter backend build
WORKDIR /app/backend
USER node

# Runtime: production dependencies and the compiled output only.
FROM base AS runtime
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
# Scripts are skipped: the Prisma client is already compiled into dist/.
RUN pnpm install --frozen-lockfile --prod --filter backend --ignore-scripts \
  && rm -rf /root/.cache /root/.local/share/pnpm
COPY --from=build /app/backend/dist backend/dist
WORKDIR /app/backend
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/v1/health/live').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/src/main.js"]
