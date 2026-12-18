# The GitHub CI component as a container. Build context: this directory.
#   docker build -t github-ci docs/components/github-ci
# Configuration is environment variables only (README.md); none is baked in.
ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}
# The base image's OS security updates, on Alpine (the default) or Debian.
RUN if command -v apk >/dev/null 2>&1; then apk upgrade --no-cache; \
    elif command -v apt-get >/dev/null 2>&1; then apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*; \
    fi
# Nothing here runs npm or corepack, and what they bundle has holes of its own.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

WORKDIR /app
# Root-owned and read-only to the process.
COPY github-ci.mjs ledger.mjs server.mjs ./

# The ledger lives here: mount a volume so it outlives the container.
RUN mkdir -p /data && chown node:node /data
VOLUME /data

ENV NODE_ENV=production \
    PORT=8787 \
    LEDGER_PATH=/data/ledger.sqlite

# The image's `node` user, uid and gid 1000.
USER 1000:1000

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["node", "server.mjs"]
