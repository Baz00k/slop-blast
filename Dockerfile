# syntax=docker/dockerfile:1
FROM node:24-alpine AS tooling
RUN apk add --no-cache libgcc libstdc++ && npm install -g @nubjs/nub@0.9.6
WORKDIR /app

FROM tooling AS build
COPY package.json nub.lock nub.jsonc ./
RUN nub ci
COPY . .
ARG VERSION=2.1.0
ARG REVISION=unknown
RUN node -e 'if (process.env.VERSION !== JSON.parse(require("fs").readFileSync("package.json")).version) throw new Error("VERSION must match package.json")'
ENV VITE_APP_VERSION=${VERSION} VITE_APP_REVISION=${REVISION}
RUN nub run build

FROM tooling AS production-dependencies
COPY package.json nub.lock nub.jsonc ./
RUN nub ci --prod

FROM node:24-alpine AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DB_PATH=/data/slop.sqlite
WORKDIR /app
COPY package.json ./
COPY --from=production-dependencies /app/node_modules ./node_modules
RUN mkdir /data && chown node:node /data && chmod 700 /data
COPY --from=build /app/dist ./dist
COPY server/http.mjs server/index.mjs server/options.mjs ./server/
COPY server/backup.mjs server/restore.mjs ./server/
COPY server/convert-legacy.mjs ./server/
COPY drizzle ./drizzle
ARG VERSION=2.1.0
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Slop Blast" \
      org.opencontainers.image.source="https://github.com/baz00k/slop-blast" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/index.mjs"]
