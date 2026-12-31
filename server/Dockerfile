FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
RUN mkdir /data && chown node /data
USER node
ENV HOST=0.0.0.0 PORT=8095 DATA_FILE=/data/button.json
CMD ["node", "src/main.js"]
