# Build from the repo root:  docker build -f backend/Dockerfile -t tradeescrow-api .
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w backend --include-workspace-root
COPY backend backend
RUN npm run build -w backend

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w backend --include-workspace-root --omit=dev
COPY --from=build /app/backend/dist backend/dist
COPY backend/deployments backend/deployments
WORKDIR /app/backend
EXPOSE 4000
USER node
CMD ["node", "--no-warnings", "dist/server.js"]
