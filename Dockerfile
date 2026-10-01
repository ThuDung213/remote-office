FROM node:24-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server ./server
COPY public ./public
ENV PORT=3000
# the SQLite database lives here; mount a volume so accounts survive redeploys
ENV DATA_DIR=/app/data
VOLUME /app/data
EXPOSE 3000
CMD ["node", "server/index.js"]
