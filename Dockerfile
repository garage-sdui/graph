# syntax=docker/dockerfile:1
# One image for the platform's Node services (gateway, subgraph registry, identity, flags);
# the compose file in the stack repo runs it with a different command each time.
FROM node:24-alpine
ARG NPM_REGISTRY=http://host.docker.internal:4873/
WORKDIR /repo
RUN npm install -g pnpm@12.26.0
COPY . .
# The company npm registry (locally a container) holds the @garage packages.
RUN printf '@garage:registry=%s\n' "$NPM_REGISTRY" > .npmrc \
  && pnpm install --frozen-lockfile \
  && pnpm -r run build
ENV NODE_ENV=production
RUN mkdir -p /data && chown node:node /data
USER node
