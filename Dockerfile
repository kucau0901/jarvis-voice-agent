# Jarvis, self-hosted.
#
# The same code that runs on Cloudflare Workers, run by Cloudflare's own
# open-source runtime (workerd, driven by wrangler in local mode) — not a port,
# so every feature behaves identically. Memory, settings and device tokens live
# in /data; mount a volume there or they are lost when the container goes.
#
# Only JARVIS_SHARED_SECRET is required. Everything else is set in the app's
# settings panel. See README.md → Docker.

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# A self-hosted Jarvis has no Cloudflare account: the template is all it needs.
RUN cp wrangler.example.jsonc wrangler.jsonc && npm run build

FROM node:22-bookworm-slim
# Debian's security updates are taken in, and the build fails if any of these is
# still older than its fix.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge '1:4.13.1+dfsg1-0+deb12u1' || { echo "passwd too old"; exit 1; }; } \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' util-linux)" ge '2.38.1-5+deb12u4' || { echo "util-linux too old"; exit 1; }; } \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge '2.36-9+deb12u15' || { echo "libc6 too old"; exit 1; }; } \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam0g)" ge '1.5.2-6+deb12u3' || { echo "libpam0g too old"; exit 1; }; } \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zlib1g)" ge '1:1.2.13.dfsg-1+deb12u1' || { echo "zlib1g too old"; exit 1; }; }
WORKDIR /app
# Only the runtime, at the exact version the lockfile pins — not the whole
# toolchain the build needed.
COPY --from=build /app/package-lock.json ./
COPY docker/proxy-retry.mjs ./docker/
# Then its proxy is taught to send a lost request again (docker/proxy-retry.mjs).
RUN npm install -g "wrangler@$(node -p "require('./package-lock.json').packages['node_modules/wrangler'].version")" \
 && npm cache clean --force \
 && node docker/proxy-retry.mjs "$(npm root -g)/wrangler/wrangler-dist/ProxyWorker.js"
COPY --from=build /app/dist ./dist
COPY docker/entrypoint.sh /usr/local/bin/jarvis-entrypoint
# The runtime writes scratch files next to its config (dist/*/.wrangler) and in
# the working directory, and it runs as the unprivileged `node` user — so both,
# and the data directory, belong to that user. Found by CI: owned by root, it
# failed with EACCES and never started.
RUN chmod +x /usr/local/bin/jarvis-entrypoint \
 && mkdir -p /data \
 && chown -R node:node /app /data

ENV PORT=8787 \
    WRANGLER_SEND_METRICS=false \
    NODE_ENV=production
USER node
VOLUME ["/data"]
EXPOSE 8787
# The app page is public (the API is not), so it makes an honest liveness check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["jarvis-entrypoint"]
