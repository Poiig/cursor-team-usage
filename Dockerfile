# 名册与密钥走 volume，不进镜像层。
# 看板运行版本由构建参数写入 GIT_SHA（Actions 的 git commit）和 RELEASED_AT（镜像构建时间）。
# 插件仍按 extension/package.json 的版本号打包，不注入 git sha。
# Node/npm 只在构建机原生架构跑：QEMU 模拟 arm64 时 node 会 SIGILL，buildx 还会一直挂起。
FROM --platform=$BUILDPLATFORM node:20-alpine AS extension-build

WORKDIR /app

COPY scripts ./scripts
COPY extension ./extension

WORKDIR /app/extension
RUN npm ci

WORKDIR /app
RUN node scripts/build-extension-asset.mjs \
  && test -f assets/reporter-base.vsix

# 依赖是纯 JS，构建机装好后拷进目标架构即可。
FROM --platform=$BUILDPLATFORM node:20-alpine AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# --- runtime ---
FROM node:20-alpine

WORKDIR /app

RUN apk add --no-cache python3 \
  && ln -sf python3 /usr/bin/python

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY --from=extension-build /app/assets ./assets

# .git 不进镜像，运行版本必须在构建时写入。
ARG GIT_SHA=
ARG RELEASED_AT=
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3780 \
    GIT_SHA=$GIT_SHA \
    RELEASED_AT=$RELEASED_AT

EXPOSE 3780

VOLUME ["/app/data"]

CMD ["node", "src/server.js"]
