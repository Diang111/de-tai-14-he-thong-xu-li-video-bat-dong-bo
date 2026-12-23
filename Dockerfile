FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY public ./public
COPY src ./src

RUN mkdir -p /app/data/storage

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "src/api/server.js"]
