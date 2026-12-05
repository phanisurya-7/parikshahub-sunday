FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/result-service/package.json ./apps/result-service/package.json

RUN npm install --workspace=packages/contracts --workspace=apps/result-service

COPY packages/contracts/tsconfig.json ./packages/contracts/tsconfig.json
COPY packages/contracts/src ./packages/contracts/src
RUN npm run build --workspace=packages/contracts

COPY apps/result-service/prisma ./apps/result-service/prisma
RUN npx prisma generate --schema=./apps/result-service/prisma/schema.prisma

COPY apps/result-service/tsconfig.json ./apps/result-service/tsconfig.json
COPY apps/result-service/src ./apps/result-service/src
RUN npm run build --workspace=apps/result-service

EXPOSE 4003

CMD ["sh", "-c", "npx prisma migrate deploy --schema=./apps/result-service/prisma/schema.prisma && npm run start --workspace=apps/result-service"]
