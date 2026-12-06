# syntax=docker/dockerfile:1
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Optional extra CA (for builds behind a TLS-inspecting proxy): docker build --secret id=ca,src=/path/ca.crt
RUN --mount=type=secret,id=ca,required=false NODE_EXTRA_CA_CERTS=/run/secrets/ca npm ci

FROM deps AS build
COPY . .
RUN npm run build

# Web image: Next.js standalone server
FROM node:22-alpine AS web
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/migrations ./migrations
USER node
EXPOSE 3000
CMD ["node", "server.js"]

# Worker + migration image: runs TypeScript directly via tsx
FROM deps AS worker
COPY . .
USER node
CMD ["npx", "tsx", "worker/index.ts"]
