FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/notification-service/package.json ./apps/notification-service/package.json

RUN npm install --workspace=packages/contracts --workspace=apps/notification-service

COPY packages/contracts/tsconfig.json ./packages/contracts/tsconfig.json
COPY packages/contracts/src ./packages/contracts/src
RUN npm run build --workspace=packages/contracts

COPY apps/notification-service/prisma ./apps/notification-service/prisma
RUN npx prisma generate --schema=./apps/notification-service/prisma/schema.prisma

COPY apps/notification-service/tsconfig.json ./apps/notification-service/tsconfig.json
COPY apps/notification-service/src ./apps/notification-service/src
RUN npm run build --workspace=apps/notification-service

EXPOSE 4004

CMD ["sh", "-c", "npx prisma migrate deploy --schema=./apps/notification-service/prisma/schema.prisma && npm run start --workspace=apps/notification-service"]
