FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
COPY scripts/prepare-pdf.mjs ./scripts/prepare-pdf.mjs
RUN npm ci

FROM dependencies AS build
COPY . .
ARG SOURCE_COMMIT
RUN NEXT_PUBLIC_BUILD_ID="$SOURCE_COMMIT" npm run build

FROM dependencies AS migrate
COPY scripts/migrate-workflow.mjs ./scripts/migrate-workflow.mjs
USER node
CMD ["sh", "-c", "node scripts/migrate-workflow.mjs && exec ./node_modules/.bin/prisma migrate deploy"]

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
ENV WORKFLOW_TARGET_WORLD=@workflow/world-postgres BYPAGE_WORKFLOW_MIGRATED=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/dist/worker/ ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./release-assets/next
COPY --from=build --chown=node:node /app/public ./release-assets/public
COPY --from=build --chown=node:node /app/public/bypage ./apps/web/public/bypage
COPY --from=build --chown=node:node /app/public/bypage-push.js ./apps/web/public/bypage-push.js
COPY --from=build --chown=node:node /app/public/licenses ./apps/web/public/licenses
COPY --from=build --chown=node:node /app/public/logos/index.html ./apps/web/public/logos/index.html
ARG SOURCE_COMMIT
ENV OTEL_SERVICE_VERSION=$SOURCE_COMMIT
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
