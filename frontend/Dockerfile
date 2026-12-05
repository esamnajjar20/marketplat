# FIX D-18: previously there was no Dockerfile at all for the frontend —
# only the backend was containerized. This mirrors the backend's
# conventions: multi-stage build, non-root user, healthcheck.

# Build context is the monorepo root: the frontend's npm lifecycle scripts run
# ../tools/build-contracts.mjs and compile packages/contracts, and the cache
# sync step reads shared/. Build with: docker build -f frontend/Dockerfile .

# ── Build Stage ──────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Files needed by the `preinstall` hook (builds @marketplat/contracts).
COPY tools ./tools
COPY packages/contracts ./packages/contracts
COPY frontend/package.json frontend/package-lock.json ./frontend/
COPY frontend/scripts/sync-tessdata.mts ./frontend/scripts/sync-tessdata.mts

WORKDIR /app/frontend
RUN npm ci

WORKDIR /app
COPY shared ./shared
COPY apps/api/src/shared ./apps/api/src/shared
COPY workers/cf-api-proxy ./workers/cf-api-proxy
COPY frontend ./frontend

WORKDIR /app/frontend

# Build-time public env vars — real values should be passed via
# --build-arg / compose build args in CI; these are safe placeholders
# matching the fallback defaults already in next.config.ts/lib/constants.ts.
ARG NEXT_PUBLIC_API_URL=http://localhost:5000
ARG NEXT_PUBLIC_APP_URL=http://localhost:3000
ARG NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=""
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL}
ENV NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=${NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME}

RUN npm run build

# ── Production Stage ─────────────────────────────────
FROM node:22-alpine AS production

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

RUN addgroup -g 1001 -S nodejs && \
    adduser -S nextjs -u 1001

# `output: 'standalone'` in next.config.ts produces a minimal,
# self-contained server bundle — no need to npm ci in this stage at all.
# Next infers the monorepo root as the tracing root, so the standalone
# server lives under frontend/.
COPY --from=builder --chown=nextjs:nodejs /app/frontend/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/frontend/.next/static ./frontend/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/frontend/public ./frontend/public

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD wget -qO- http://localhost:3000/ || exit 1

CMD ["node", "frontend/server.js"]
