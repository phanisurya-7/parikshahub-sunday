FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/exam-operations-service/package.json ./apps/exam-operations-service/package.json

RUN npm install --workspace=packages/contracts --workspace=apps/exam-operations-service

COPY packages/contracts/tsconfig.json ./packages/contracts/tsconfig.json
COPY packages/contracts/src ./packages/contracts/src
RUN npm run build --workspace=packages/contracts

COPY apps/exam-operations-service/prisma ./apps/exam-operations-service/prisma
RUN npx prisma generate --schema=./apps/exam-operations-service/prisma/schema.prisma

COPY apps/exam-operations-service/tsconfig.json ./apps/exam-operations-service/tsconfig.json
COPY apps/exam-operations-service/src ./apps/exam-operations-service/src
RUN npm run build --workspace=apps/exam-operations-service

EXPOSE 4002

CMD ["sh", "-c", "npx prisma migrate deploy --schema=./apps/exam-operations-service/prisma/schema.prisma && npm run start --workspace=apps/exam-operations-service"]
