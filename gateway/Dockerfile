FROM node:24-alpine

WORKDIR /app/gateway
COPY package.json ./
COPY server ./server
COPY host ./host
COPY probes ./probes

RUN mkdir -p /data && chown -R node:node /app /data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4178 \
    HERDR_MOBILE_DATA=/data \
    HERDR_SAAS_RELAY_ONLY=1 \
    HERDR_MULTI_TENANT=1 \
    HERDR_TRUST_PROXY=1 \
    HERDR_USE_SQLITE=1 \
    PYTHONDONTWRITEBYTECODE=1

USER node
EXPOSE 4178

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4178) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/index.mjs"]
