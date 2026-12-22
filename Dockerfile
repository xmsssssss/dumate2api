ARG NODE_IMAGE=docker.m.daocloud.io/library/node:24-bookworm-slim
# web/dist and the sole production dependency (playwright-core) are portable JS.
# Compile once on the runner. Keep Chromium and all OS packages target-native.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build

ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG PNPM_VERSION=10

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_NPM_REGISTRY=${NPM_REGISTRY} \
    npm_config_registry=${NPM_REGISTRY} \
    npm_config_fetch_retries=5 \
    npm_config_fetch_timeout=120000 \
    npm_config_network_concurrency=8

RUN corepack enable \
  && corepack prepare pnpm@${PNPM_VERSION} --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod --prefer-offline --reporter=append-only
COPY channels.def.json ./

WORKDIR /app/web
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prefer-offline --reporter=append-only
COPY web/ ./
RUN pnpm run build


FROM ${NODE_IMAGE} AS runtime

ARG DEBIAN_MIRROR=http://repo.huaweicloud.com/debian
ARG DEBIAN_SECURITY_MIRROR=http://repo.huaweicloud.com/debian-security

ENV NODE_ENV=production \
    DEBIAN_FRONTEND=noninteractive \
    DUMATE2API_HOST=127.0.0.1 \
    DUMATE2API_PORT=18081 \
    DUMATE_ADMIN_HOST=0.0.0.0 \
    DUMATE_ADMIN_PORT=9080 \
    DUMATE_ADMIN_GATEWAY_PORT=18081 \
    DUMATE_ADMIN_DATA=/app/data \
    DUMATE_BROWSER_PATH=/usr/bin/chromium

# The slim runtime has no CA bundle until apt installs ca-certificates.
RUN --mount=type=cache,id=dumate-apt-cache,target=/var/cache/apt,sharing=locked \
  set -eux; \
  case "${DEBIAN_MIRROR}" in \
    https://repo.huaweicloud.com/*) DEBIAN_MIRROR="http://${DEBIAN_MIRROR#https://}" ;; \
  esac; \
  case "${DEBIAN_SECURITY_MIRROR}" in \
    https://repo.huaweicloud.com/*) DEBIAN_SECURITY_MIRROR="http://${DEBIAN_SECURITY_MIRROR#https://}" ;; \
  esac; \
  for source in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do \
    [ -f "$source" ] || continue; \
    sed -i \
      -e "s|http://deb.debian.org/debian-security|${DEBIAN_SECURITY_MIRROR}|g" \
      -e "s|https://deb.debian.org/debian-security|${DEBIAN_SECURITY_MIRROR}|g" \
      -e "s|http://deb.debian.org/debian|${DEBIAN_MIRROR}|g" \
      -e "s|https://deb.debian.org/debian|${DEBIAN_MIRROR}|g" \
      "$source"; \
  done; \
  printf '%s\n' \
    'Acquire::Retries "5";' \
    'Acquire::Languages "none";' \
    'Acquire::http::Timeout "30";' \
    'Acquire::https::Timeout "30";' \
    > /etc/apt/apt.conf.d/99dumate-network; \
  rm -rf /var/lib/apt/lists/*; \
  apt-get update; \
  apt-get install -y --no-install-recommends ca-certificates chromium fonts-wqy-zenhei gosu tini

WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/web/dist ./web/dist
COPY package.json pnpm-lock.yaml ./
COPY channels.def.json ./
COPY src ./src
COPY login-helper ./login-helper
COPY docker/healthcheck.js ./docker/healthcheck.js
COPY docker/entrypoint.sh /usr/local/bin/dumate-entrypoint

RUN mkdir -p /app/data \
  && chown -R node:node /app/data \
  && chmod +x /usr/local/bin/dumate-entrypoint

EXPOSE 9080
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "docker/healthcheck.js"]

STOPSIGNAL SIGTERM

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/dumate-entrypoint"]
