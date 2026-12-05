FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/backend/package.json ./apps/backend/package.json

RUN npm install --workspace=packages/contracts --workspace=apps/backend

COPY packages/contracts/tsconfig.json ./packages/contracts/tsconfig.json
COPY packages/contracts/src ./packages/contracts/src
RUN npm run build --workspace=packages/contracts

COPY apps/backend/prisma ./apps/backend/prisma
RUN npx prisma generate --schema=./apps/backend/prisma/schema.prisma

COPY apps/backend/tsconfig.json ./apps/backend/tsconfig.json
COPY apps/backend/src ./apps/backend/src
RUN npm run build --workspace=apps/backend

EXPOSE 4001

CMD ["npm", "run", "start", "--workspace=apps/backend"]
