# Relay Hub image — zero npm dependencies; just Node 24 and this directory.
FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY assets ./assets
COPY public ./public

# Data and configuration live in a volume so the SQLite database survives upgrades.
VOLUME ["/data"]
ENV RELAYHUB_CONFIG=/data/relayhub.config.json
EXPOSE 8787

# Run as an unprivileged user; /data must be writable by it (chown 1000:1000 data on the host).
RUN addgroup -S relay && adduser -S -G relay -h /app relay && mkdir -p /data && chown -R relay:relay /data /app
USER relay

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.RELAYHUB_PORT||process.env.PORT||8787) + '/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "bin/relayhub.js", "serve"]
