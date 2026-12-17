FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
RUN npm ci
COPY apps/web apps/web
# Prefix the app is served under; "/" is the domain root. Baked into the bundle, so
# serving it elsewhere means rebuilding. Declared here to keep the layers above cached.
ARG WEB_BASE_PATH=/
ENV WEB_BASE_PATH=$WEB_BASE_PATH
RUN npm run build --workspace @heapstash/web

FROM nginx:1.27-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
