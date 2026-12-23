FROM node:22-alpine

WORKDIR /app

# Install deps first for better layer caching. Use the lockfile for reproducible builds.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --chown=node:node . .

ENV PORT=8787
EXPOSE 8787

# Nothing in here needs root.
USER node

# The schema file only adds what is missing, so it is safe on every start and the
# new code never runs against old tables.
CMD ["sh", "-c", "node migrate.js && exec node server.js"]
