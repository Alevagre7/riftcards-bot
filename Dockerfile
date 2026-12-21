# ---- Build stage ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- Runtime stage ----
# We use `npm ci --omit=dev` here rather than copying node_modules then pruning
# because `ci --omit=dev` installs only production deps deterministically and
# avoids shipping devDependencies even transiently. The resulting node_modules
# is measurably smaller than a pruned full install.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=build /app/dist ./dist

# Ensure the non-root node user owns the app directory and default /data mount point.
RUN mkdir -p /data && chown -R node:node /app /data

# The bot persists per-user settings to a SQLite file at /data
# (see ADR-0006). Production deployments should mount a named volume here, e.g.
# `-v riftbot-data:/data`.
VOLUME ["/data"]

USER node

HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]

CMD ["node", "dist/index.js"]
