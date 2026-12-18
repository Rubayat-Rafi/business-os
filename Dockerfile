FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY prisma ./prisma
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @businessos/shared build && \
    pnpm --filter @businessos/business-rules build && \
    pnpm --filter @businessos/integrations build && \
    pnpm --filter @businessos/ui build && \
    pnpm --filter @businessos/web build && \
    pnpm exec prisma generate --schema=prisma/schema.prisma && \
    pnpm --filter @businessos/api build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    SERVE_WEB=true \
    PORT=3001 \
    BUSINESSOS_OCR_ENGINE=auto \
    BUSINESSOS_OCR_PYTHON=/opt/ocr-venv/bin/python \
    DOCUMENT_EXTRACTION_PROVIDER=openai \
    DOCUMENT_EXTRACTION_MODEL=gpt-5.4-mini \
    OPENAI_CHAT_MODEL=gpt-5.4-mini

RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 python3-venv python3-pip libgomp1 curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

COPY requirements-ocr-fast.txt ./requirements-ocr-fast.txt
RUN python3 -m venv /opt/ocr-venv && \
    /opt/ocr-venv/bin/pip install --no-cache-dir --upgrade pip && \
    /opt/ocr-venv/bin/pip install --no-cache-dir -r requirements-ocr-fast.txt

COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/src/common/crypto.ts ./apps/api/src/common/crypto.ts
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY scripts/ocr_invoices.py ./scripts/ocr_invoices.py
COPY scripts/bootstrap.ts ./scripts/bootstrap.ts

RUN groupadd -r businessos && useradd -r -g businessos businessos && \
    mkdir -p /app/.data/private-storage && chown -R businessos:businessos /app/.data /opt/ocr-venv

USER businessos
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS http://127.0.0.1:3001/api/v1/health || exit 1
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma && node apps/api/dist/main.js"]
