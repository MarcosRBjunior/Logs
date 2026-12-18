# Teste_E2E livraria API (Express 5 + knex). Build context: sources/repos/Teste_E2E.
# Plain JavaScript, no build step. The schema comes from docker/init, mounted in the database container.
FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
USER node
EXPOSE 3000
# `npm start` requires a .env file (--env-file=.env); configuration comes from the container environment instead.
CMD ["node", "src/server.js"]
