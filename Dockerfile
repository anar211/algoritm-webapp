# syntax=docker/dockerfile:1.7
# ── 1. Сборка: фронт (Vite) + бэкенд (tsc) + автотесты ─────────────────
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.server.json vitest.config.ts ./
COPY web ./web
COPY src ./src
COPY migrations ./migrations
COPY tests ./tests
# Тесты гоняются на встроенном PostgreSQL (PGlite) — сборка падает, если они красные
RUN npm test
RUN npm run build

# ── 2. Только prod-зависимости ─────────────────────────────────────────
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ── 3. Рантайм ─────────────────────────────────────────────────────────
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
COPY package.json ./
USER node
EXPOSE 8080
# Миграции применяются автоматически при старте (advisory lock защищает от гонки реплик)
CMD ["node", "dist/server/index.js"]
