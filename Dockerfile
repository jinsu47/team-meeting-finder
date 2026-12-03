FROM node:24-alpine

WORKDIR /app

COPY --chown=node:node server.mjs login.html login.css index.html styles.css app.js scheduler.js meeting-store.js ./
COPY --chown=node:node assets/calendar.svg ./assets/calendar.svg

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    LOGIN_SECRET_FILE=/run/secrets/meeting_auth

USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
