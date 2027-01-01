# Puts the finished app together in /app: the API, its packages and the built client.
# It runs on a developer's machine, because Vite needs more memory than a small server has.
# deploy/deploy.sh copies /app to the server, where deploy/Dockerfile makes the image.
FROM node:26-alpine AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/

FROM manifests AS client
RUN npm ci
COPY shared shared
COPY client client
RUN npm run build

FROM manifests
RUN npm ci --omit=dev -w server -w shared
COPY shared/src shared/src
COPY server/src server/src
COPY --from=client /app/client/dist client/dist
