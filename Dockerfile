FROM node:24-alpine

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
WORKDIR /app

COPY --chown=node:node dev-server.mjs index.html manifest.json metadata.json extended-metadata.json ai-knowledge.json *.png *.webp *.jpg *.svg *.ico ./
COPY --chown=node:node shared/ ./shared/
COPY --chown=node:node home/ ./home/
COPY --chown=node:node governance/ ./governance/
COPY --chown=node:node pool/ ./pool/
COPY --chown=node:node starch/ ./starch/
COPY --chown=node:node stake/ ./stake/
COPY --chown=node:node locales/ ./locales/
COPY --chown=node:node vendor/ ./vendor/
COPY --chown=node:node delegators/ ./delegators/
COPY --chown=node:node drep/ ./drep/
COPY --chown=node:node docker/site-config.js ./shared/site-config.js

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dev-server.mjs"]
