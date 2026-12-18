# BibliotecaCrud API (Express + Mongoose). Build context: sources/repos/BibliotecaCrud.
# Plain JavaScript, no build step; the port is fixed at 3000 in server.js.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js ./
COPY src ./src
USER node
EXPOSE 3000
CMD ["node", "server.js"]
