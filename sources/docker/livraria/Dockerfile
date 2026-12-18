# Teste_E2E livraria API (Express 5 + knex). Build context: sources/repos/Teste_E2E.
# Plain JavaScript, no build step. The schema comes from docker/init, mounted in the database container.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
USER node
EXPOSE 3000
# `npm start` requires a .env file (--env-file=.env); configuration comes from the container environment instead.
CMD ["node", "src/server.js"]
