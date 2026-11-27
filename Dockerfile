# Beastwars game server: static client + WebSocket lobby/rooms on one port.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY shared ./shared
COPY client ./client
# Quake 3 .pk3 maps are mounted at runtime (-v /path/to/maps:/app/maps)
RUN mkdir -p maps
EXPOSE 3000
USER node
CMD ["node", "server/index.js"]
