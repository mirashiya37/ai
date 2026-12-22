# ベースイメージはダイジェストで固定する(タグが指す中身が、知らないうちに変わらないように)。
# 更新するときは `docker buildx imagetools inspect node:lts-slim` で新しいダイジェストを調べ、ビルドして確かめてから差し替える
FROM node:lts-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base

# ビルド用依存パッケージの取得(package-lock.json の変更時だけ再実行)
FROM base AS deps
WORKDIR /ai
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund

# TypeScript の strict ビルド(型エラー 0 件必須)
FROM deps AS builder
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# 本番実行用の最小依存パッケージのみ取得(devDependencies を除外)
FROM base AS runtime-deps
WORKDIR /ai
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --no-audit --no-fund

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

# 実行用イメージ(@napi-rs/canvas は Skia 内蔵のため Cairo/Pango 系パッケージ不要)
FROM base

# tini・証明書・Sudachi 用の python3 を入れる
RUN apt-get update && apt-get install --no-install-recommends -y \
  tini \
  ca-certificates \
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
