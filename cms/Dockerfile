# LAPFIRE Parts — CMS and commerce backend (Strapi 5), production image.
#
# Host-neutral: any platform that runs a container with a persistent process
# (not a serverless function) can run this. It holds no secret and no data;
# every setting is an environment variable (see .env.example) and all state
# lives in PostgreSQL and the media bucket.
#
#   docker build -t store-cms cms/
#   docker run --env-file <file> -p 1337:1337 store-cms
#
# Health check for the platform:  GET /_ready  (200 only when the database answers)
#
# Resources: Strapi documents a minimum of 1 core and 2 GB RAM (recommended
# 2+ cores, 4 GB+). CI runs this image under exactly that minimum.
# Writable paths: /app/.tmp, /app/database/migrations, /app/public/uploads.
# /app/public/uploads holds uploaded images ONLY when no R2 bucket is
# configured; it is lost with the container unless a volume is mounted there.
# Run ONE instance: scheduled jobs and rate limits live in the process.

# ── build: compile the server and the admin panel ───────────────────────────
# Node 24: the version the lockfile was written with and the one CI tests on.
FROM node:24-bookworm-slim AS build
WORKDIR /app
# better-sqlite3 falls back to compiling when no prebuilt binary matches.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NODE_ENV=production
RUN npm run build && npm prune --omit=dev

# ── runtime ─────────────────────────────────────────────────────────────────
FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=1337
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/src/plugins ./src/plugins
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/favicon.png ./favicon.png
COPY --from=build --chown=node:node /app/templates ./templates
COPY --from=build --chown=node:node /app/tsconfig.json ./tsconfig.json
# Strapi creates database/migrations at boot if it is missing, so it must exist
# and be writable by the unprivileged user.
RUN mkdir -p /app/.tmp /app/public/uploads /app/database/migrations \
  && chown -R node:node /app/.tmp /app/public /app/database
USER node
EXPOSE 1337
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||1337)+'/_ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# `node` directly rather than `npm start`, so the platform's SIGTERM reaches
# Strapi and it shuts down cleanly (closing its database pool).
CMD ["node", "node_modules/@strapi/strapi/bin/strapi.js", "start"]
