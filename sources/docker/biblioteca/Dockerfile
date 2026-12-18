# BibliotecaCrud API (Express + Mongoose). Build context: sources/repos/BibliotecaCrud.
# Plain JavaScript, no build step; the port is fixed at 3000 in server.js.
FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js ./
COPY src ./src
USER node
EXPOSE 3000
CMD ["node", "server.js"]
