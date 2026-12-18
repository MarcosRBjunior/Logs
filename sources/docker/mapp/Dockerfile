# Mapp API (Express + Prisma). Build context: sources/repos/Mapp (repository root),
# because `api/` is an npm workspace and the lockfile lives at the root.
# package.json requires Node >= 24.
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY api ./api
COPY web/package.json ./web/package.json
# postinstall runs `prisma generate`, which writes the client into api/src/generated before the build.
RUN npm ci -w api
RUN npm run build -w api

# The runtime keeps dev dependencies: `prisma migrate deploy` (prisma CLI) and the reader-role
# script (tsx) run at start-up, through the repository's own `db:migrate` steps.
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json /app/tsconfig.base.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/api ./api
WORKDIR /app/api
USER node
EXPOSE 3333
CMD ["sh", "-c", "npx prisma migrate deploy && npx tsx prisma/roles.ts && exec node --enable-source-maps dist/server.js"]
