# Boğaz Gemi Trafiği — bağımlılıksız Node.js sunucusu
FROM node:22-alpine
WORKDIR /app
COPY web ./web
COPY server ./server
COPY package.json ./
ENV PORT=8080 HOST=0.0.0.0 UPSTREAM=openwaters
EXPOSE 8080
EXPOSE 10110/udp
USER node
CMD ["node", "server/server.js"]
