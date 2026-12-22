FROM node:20-bookworm-slim AS builder

WORKDIR /app

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable

COPY package.json pnpm-lock.yaml ./
COPY patches ./patches

RUN pnpm install --frozen-lockfile

COPY . .

ARG VITE_SUPABASE_URL=""
ARG VITE_SUPABASE_ANON_KEY=""
ARG VITE_SITE_URL=""
ARG VITE_APP_ID=""
ARG VITE_ANALYTICS_ENDPOINT=""
ARG VITE_ANALYTICS_WEBSITE_ID=""

ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
ENV VITE_SITE_URL=$VITE_SITE_URL
ENV VITE_APP_ID=$VITE_APP_ID
ENV VITE_ANALYTICS_ENDPOINT=$VITE_ANALYTICS_ENDPOINT
ENV VITE_ANALYTICS_WEBSITE_ID=$VITE_ANALYTICS_WEBSITE_ID

RUN pnpm build

FROM node:20-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/supabase/migrations ./supabase/migrations
COPY --from=builder /app/drizzle.config.ts ./drizzle.config.ts
COPY --from=builder /app/scripts/migrate-retention-documents.ts ./scripts/migrate-retention-documents.ts
COPY --from=builder /app/scripts/migrate-legacy-manual-advances.ts ./scripts/migrate-legacy-manual-advances.ts
COPY --from=builder /app/scripts/enable-legacy-manual-advances.ts ./scripts/enable-legacy-manual-advances.ts
COPY --from=builder /app/scripts/migrate-secondary-financial-groups.ts ./scripts/migrate-secondary-financial-groups.ts
COPY --from=builder /app/scripts/migrate-article-isv-retention.ts ./scripts/migrate-article-isv-retention.ts
COPY --from=builder /app/scripts/migrate-article-cost-history.ts ./scripts/migrate-article-cost-history.ts
COPY --from=builder /app/scripts/backfill-article-cost-history.ts ./scripts/backfill-article-cost-history.ts
COPY --from=builder /app/scripts/migrate-foreign-purchases.ts ./scripts/migrate-foreign-purchases.ts
COPY --from=builder /app/scripts/migrate-supplier-credits.ts ./scripts/migrate-supplier-credits.ts
COPY --from=builder /app/scripts/migrate-invoice-settlement.ts ./scripts/migrate-invoice-settlement.ts
COPY --from=builder /app/scripts/migrate-purchase-order-billing.ts ./scripts/migrate-purchase-order-billing.ts
COPY --from=builder /app/scripts/migrate-user-profile-fields.ts ./scripts/migrate-user-profile-fields.ts
COPY --from=builder /app/scripts/migrate-inventory-cutoff-report.ts ./scripts/migrate-inventory-cutoff-report.ts
COPY --from=builder /app/scripts/import-inventory-cutoff-baseline.ts ./scripts/import-inventory-cutoff-baseline.ts
COPY --from=builder /app/scripts/activate-invoice-settlement.ts ./scripts/activate-invoice-settlement.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=builder /app/docker ./docker

RUN chmod +x /app/docker/start.sh

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["./docker/start.sh"]
