# One image: builds the Vite app, then runs the backend, which serves the
# built app from ../../app/dist (see backend/src/server.js). Same origin for
# pages and API, so the phone app needs no CORS or backend URL config.
# The landing page is served from the same origin at /welcome/.

FROM node:22-slim AS app
WORKDIR /build/app
COPY app/package.json app/package-lock.json ./
# npm install, not npm ci: see the note in .github/workflows/ci.yml.
RUN npm install --no-audit --no-fund
COPY app/ ./
# Build-time public config (all optional; defaults are testnet).
ARG VITE_HORIZON_URL
ARG VITE_SOROBAN_RPC_URL
ARG VITE_NETWORK_PASSPHRASE
ARG VITE_USDC_ASSET_CODE
ARG VITE_ORACLE_CONTRACT_ID
RUN npm test && npm run build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /srv/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY backend/src ./src
COPY --from=app /build/app/dist /srv/app/dist
COPY landing /srv/landing
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
