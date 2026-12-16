FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY m365.js admin-oidc.js operations.js backup-scheduler.js discovery.js own-skills.js modern.js modern-upstream.js skills.js jira-skill.md vault.js stats.js stats-client.js stats.css backup.js bridge.js directory.js pending.js origin.js services.js appearance.js portal.js portal-client.js portal.css index.html pilot.js identity.js app.js proxy.js server.js register.js ./
USER node
CMD ["node", "server.js"]
