#!/bin/sh
set -eu

if [ "${RUN_DB_PUSH:-false}" = "true" ]; then
  echo "Running database sync with drizzle-kit push..."
  pnpm db:push
fi

pnpm db:migrate-article-isv-retention
pnpm db:migrate-article-cost-history
if [ -n "${FOREIGN_MIGRATION_EXPECT_HOST:-}" ]; then
  pnpm db:migrate-foreign-purchases
fi
exec node dist/index.js
