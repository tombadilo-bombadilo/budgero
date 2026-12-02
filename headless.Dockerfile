# syntax=docker/dockerfile:1.6

### Stage 1: Build the headless bundle
# --platform=$BUILDPLATFORM: the bundle and sql.js (JS + wasm) are
# architecture-independent, so this stage always runs natively on the build host.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build

WORKDIR /app

RUN npm install -g pnpm@11.1.2

# Copy workspace manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/runtime/package.json packages/runtime/
COPY packages/ops/package.json packages/ops/
COPY packages/headless/package.json packages/headless/

# Install dependencies with pnpm store cache
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    CI=true pnpm install --frozen-lockfile --prod=false

# Copy source (esbuild bundles core, runtime and ops straight from src)
COPY packages/core ./packages/core
COPY packages/runtime ./packages/runtime
COPY packages/ops ./packages/ops
COPY packages/headless ./packages/headless

# sql.js stays external to the bundle: copy it out, dereferencing pnpm symlinks
RUN pnpm --filter @budgero/headless build \
 && mkdir -p /out/node_modules \
 && cp -rL packages/headless/node_modules/sql.js /out/node_modules/sql.js

### Stage 2: Runtime
FROM node:22-alpine

LABEL org.opencontainers.image.source="https://github.com/tombadilo-bombadilo/budgero" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

# The base image's `node` user is uid 1000; the worker runs as 1001.
RUN addgroup -g 1001 headless \
 && adduser -D -H -u 1001 -G headless headless \
 && mkdir -p /data \
 && chown 1001:1001 /data

COPY --from=build /app/packages/headless/dist/ /app/dist/
COPY --from=build /out/node_modules/ /app/node_modules/

ENV HEADLESS_CONFIG_DIR=/data
VOLUME /data
USER 1001
WORKDIR /app
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1

ENTRYPOINT ["node", "/app/dist/headless.mjs"]
