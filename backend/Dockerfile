FROM node:22-bookworm
WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update && apt-get install -y python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN npm_config_build_from_source=true npm_config_nodedir=/usr/local npm ci --omit=dev
RUN node -e "require('sqlite3')"
COPY src ./src
# The server runs as `node`, and COPY keeps the files' permissions. The VPS
# updater checks the code out with umask 077 (owner-only), which once left
# server.js unreadable and the API in a restart loop: make the code readable
# whatever the checkout's permissions were.
RUN chmod -R a+rX /app/src
# SQLite, password hashing (scrypt) and file access share Node's thread pool,
# 4 threads by default: a burst of sign-ins could hold every database query
# behind the hashing (load test, load/run.mjs). 16 keeps them apart.
ENV UV_THREADPOOL_SIZE=16
USER node
CMD ["node", "src/server.js"]
