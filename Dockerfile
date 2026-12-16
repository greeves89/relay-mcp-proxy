FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY m365.js admin-oidc.js operations.js backup-scheduler.js discovery.js own-skills.js modern.js modern-upstream.js skills.js jira-skill.md vault.js stats.js stats-client.js stats.css backup.js clients.js bridge.js directory.js pending.js origin.js services.js appearance.js portal.js portal-client.js portal.css index.html pilot.js identity.js app.js proxy.js server.js register.js ./
# COPY übernimmt auch 0600 aus einem Checkout mit umask 077.
RUN chmod 0644 /app/*.js /app/*.json /app/*.html /app/*.css /app/*.md
USER node
RUN node -e "const fs = require('node:fs'); for (const f of fs.readdirSync('/app')) fs.accessSync('/app/' + f, fs.constants.R_OK)"
CMD ["node", "server.js"]
