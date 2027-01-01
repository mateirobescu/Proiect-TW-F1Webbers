# The image that runs on the server. It only copies files, so building it there is cheap.
# Nothing in them depends on the processor: argon2 brings its binaries for all of them.
FROM node:26-alpine
LABEL app=f1webbers-tickets
ENV NODE_ENV=production
WORKDIR /app
COPY . ./
USER node
CMD ["node", "server/src/server.js"]
