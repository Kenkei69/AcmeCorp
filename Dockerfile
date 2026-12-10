FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY backend ./backend
COPY frontend ./frontend

RUN mkdir -p /data
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data
ENV NETWORK=sepolia
ENV CONFIRMATIONS_REQUIRED=1
ENV BANK_PROVIDER=mock

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "backend/server.js"]
