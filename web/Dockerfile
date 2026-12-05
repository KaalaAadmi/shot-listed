# ShotListed web app: Next.js standalone server. Build from the repo root (it needs ../prompts):
#   docker build -f web/Dockerfile -t shot-listed-web --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_... .

FROM node:22-alpine AS deps
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY prompts ./prompts
COPY web ./web
COPY --from=deps /app/web/node_modules ./web/node_modules
WORKDIR /app/web
# Clerk's publishable key is public and baked into the browser bundle.
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY \
    NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in \
    NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /app/web/.next/standalone ./
COPY --from=build --chown=app:app /app/web/.next/static ./.next/static
COPY --from=build --chown=app:app /app/web/public ./public
# Migrations run at start (src/instrumentation.ts) from ./drizzle.
COPY --from=build --chown=app:app /app/web/drizzle ./drizzle
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -qO- http://127.0.0.1:3000/sign-in >/dev/null || exit 1
CMD ["node", "server.js"]
