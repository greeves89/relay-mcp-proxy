FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY identity.js app.js proxy.js server.js register.js ./
USER node
CMD ["node", "server.js"]
