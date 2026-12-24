# syntax=docker/dockerfile:1
FROM node:26-alpine AS base

FROM base AS tooling
RUN apk add --no-cache libgcc libstdc++ && npm install -g @nubjs/nub@0.9.6
WORKDIR /app

FROM tooling AS build
COPY package.json nub.lock nub.jsonc .npmrc ./
RUN nub ci
COPY . .
ARG VERSION=unknown
RUN node -e 'if (process.env.VERSION !== "unknown" && process.env.VERSION !== JSON.parse(require("fs").readFileSync("package.json")).version) throw new Error("VERSION must match package.json")'
RUN nub run build

FROM tooling AS production-dependencies
COPY package.json nub.lock nub.jsonc .npmrc ./
RUN nub ci --prod

FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DB_PATH=/data/slop.sqlite
WORKDIR /app
COPY package.json LICENSE ./
COPY --from=production-dependencies /app/node_modules ./node_modules
RUN mkdir /data && chown node:node /data && chmod 700 /data
COPY --from=build /app/dist ./dist
COPY scripts/backup.mjs scripts/restore.mjs scripts/convert-legacy.mjs ./scripts/
COPY drizzle ./drizzle
ARG VERSION=unknown
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Slop Arcade" \
      org.opencontainers.image.source="https://github.com/Baz00k/slop-blast" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "dist/server/server.js"]
