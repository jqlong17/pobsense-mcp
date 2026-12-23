FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    POBSENSE_API_URL=http://host.docker.internal:4891
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json LICENSE ./
COPY src ./src

# Run as unprivileged node user
USER node

ENTRYPOINT ["node", "src/index.mjs"]
