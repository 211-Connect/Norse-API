FROM node:24-bookworm-slim AS base

FROM base AS dependency-installer
WORKDIR /opt/norse/deps
COPY package*.json .npmrc ./
RUN npm ci

FROM base AS builder
WORKDIR /opt/norse/build
COPY --from=dependency-installer /opt/norse/deps/node_modules ./node_modules
COPY . .
RUN npm run build && npm prune --omit=dev

FROM base AS runner
WORKDIR /opt/norse
RUN apt-get update \
  && apt-get install --no-install-recommends -y tini=0.19.0-1+b3 \
  && rm -rf /var/lib/apt/lists/* \
  && chown -R node:node /opt/norse
COPY --from=builder --chown=node:node /opt/norse/build/node_modules ./node_modules
COPY --from=builder --chown=node:node /opt/norse/build/dist ./dist
# The analytics writer migrates its database when it starts (src/analytics/v2/writer/migrate.ts).
COPY --from=ghcr.io/amacneil/dbmate:2.39.0@sha256:cf738768465232029c7f74bf0512f8e7d3a50e074ee59dcdc36843b5916b46a4 /usr/local/bin/dbmate /usr/local/bin/dbmate
COPY --chown=node:node analytics-db/migrations ./analytics-db/migrations
USER node
ARG NODE_ENV=production
ENV NODE_ENV=$NODE_ENV
ARG PORT=8080
ENV PORT=$PORT
# Release identity, reported on /health and the x-norse-api-release header.
# Last in the stage so a new value never invalidates the cached layers above.
ARG APP_VERSION=unknown
ENV APP_VERSION=$APP_VERSION
ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
EXPOSE $PORT

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
