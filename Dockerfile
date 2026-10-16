# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
ARG VERSION=1.2.0
ARG REVISION=unknown
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN node -e 'if (process.env.VERSION !== JSON.parse(require("fs").readFileSync("package.json")).version) throw new Error("VERSION must match package.json")'
ENV VITE_APP_VERSION=${VERSION} VITE_APP_REVISION=${REVISION}
RUN npm run build

FROM nginxinc/nginx-unprivileged:stable-alpine AS runtime
ARG VERSION=1.2.0
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Slop Blast" \
      org.opencontainers.image.source="https://github.com/baz00k/slop-blast" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
COPY nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist /usr/share/nginx/html
USER 101:101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
