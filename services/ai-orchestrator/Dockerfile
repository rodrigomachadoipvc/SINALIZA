# syntax=docker/dockerfile:1
# Build context: repository root (see .github/workflows/ci.yml).

FROM node:24-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/service-kit/package.json packages/service-kit/
COPY services/ai-orchestrator/package.json services/ai-orchestrator/
RUN pnpm install --frozen-lockfile --filter ai-orchestrator...
COPY packages/ packages/
COPY services/ai-orchestrator/ services/ai-orchestrator/
RUN pnpm --filter @sinaliza/shared build \
 && pnpm --filter @sinaliza/service-kit build \
 && pnpm --filter ai-orchestrator build \
 && pnpm --filter ai-orchestrator deploy --prod --legacy /out \
 && cp -r services/ai-orchestrator/dist /out/dist

FROM node:24-alpine
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/health/live >/dev/null || exit 1
# Applies pending migrations, then starts the API (in Kubernetes an initContainer migrates).
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && node dist/main.js"]
