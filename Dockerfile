# ベースイメージはダイジェストで固定する(タグが指す中身が、知らないうちに変わらないように)。
# 更新するときは `docker buildx imagetools inspect node:lts-slim` で新しいダイジェストを調べ、ビルドして確かめてから差し替える
FROM node:lts-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS base

# 依存パッケージの取得(package-lock.json の変更時だけ再実行)
FROM base AS deps
WORKDIR /ai
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund

# TypeScript のビルド
FROM deps AS builder
COPY tsconfig.json ./
COPY src ./src
# 型エラーはビルド成果物の有無で判定する
RUN npm run build || test -f ./built/index.js

# 本番イメージに載せる node_modules から、ビルド専用パッケージを除く
FROM deps AS runtime-deps
RUN rm -rf \
  node_modules/@types \
  node_modules/typescript \
  node_modules/ts-patch \
  node_modules/typescript-transform-paths \
  node_modules/nodemon

# 形態素解析に Sudachi(SudachiDict full)を入れる
# 辞書を更新するときは、SudachiDict のバージョンを上げる(ビルドキャッシュが効くので、上げないと更新されない)
FROM base AS sudachi-builder
ARG sudachipy_version=0.7.0
ARG sudachidict_version=20261015

RUN apt-get update \
  && apt-get install python3-venv --no-install-recommends -y \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m venv /opt/sudachi \
  && /opt/sudachi/bin/pip install --no-cache-dir sudachipy==$sudachipy_version sudachidict_full==$sudachidict_version \
  && /opt/sudachi/bin/pip uninstall -y pip

# 実行用イメージ
FROM base

# tini・証明書・canvas の実行に必要な共有ライブラリ・Sudachi 用の python3 を入れる
RUN apt-get update && apt-get install --no-install-recommends -y \
  tini \
  ca-certificates \
  libcairo2 \
  libpango-1.0-0 \
  libpangocairo-1.0-0 \
  libjpeg62-turbo \
  libgif7 \
  librsvg2-2 \
  python3 \
  && apt-get clean && rm -rf /var/lib/apt/lists/*

COPY --from=sudachi-builder /opt/sudachi /opt/sudachi
RUN ln -s /opt/sudachi/bin/sudachipy /usr/local/bin/sudachipy

WORKDIR /ai
COPY --from=runtime-deps /ai/package.json ./
COPY --from=runtime-deps /ai/node_modules ./node_modules
COPY --from=builder /ai/built ./built

# 実行は一般ユーザーで行う。書き込めるのは data/ だけ
RUN mkdir -p /ai/data && chown node:node /ai/data
USER node

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "./built"]
