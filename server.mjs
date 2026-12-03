import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { isVersion, meetingIdPattern, openMeetingDatabase, readMeeting } from "./meeting-db.mjs";

const trustCloudflare = process.env.TRUST_CLOUDFLARE === "1";
const maxJsonBytes = 256 * 1024;
const maxMeetingStreams = 128;
const meetingHeartbeatMs = 15_000;
const responseHeaders = {
  "Cache-Control": "no-store, max-age=0",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
};

function loadFile(path, type) {
  return { type, body: readFileSync(new URL(path, import.meta.url)) };
}

function loadPages() {
  const index = loadFile("./index.html", "text/html; charset=utf-8");
  const javascript = "text/javascript; charset=utf-8";
  return new Map([
    ["/", index],
    ["/index.html", index],
    ["/styles.css", loadFile("./styles.css", "text/css; charset=utf-8")],
    ["/scheduler.js", loadFile("./scheduler.js", javascript)],
    ["/meeting-store.js", loadFile("./meeting-store.js", javascript)],
    ["/shared-meeting-store.js", loadFile("./shared-meeting-store.js", javascript)],
    ["/app.js", loadFile("./app.js", javascript)],
    ["/assets/calendar.svg", loadFile("./assets/calendar.svg", "image/svg+xml")],
  ]);
}

function shouldSendHsts(request) {
  const authority = request.headers.host ?? "";
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(authority);
  return request.socket.encrypted || request.headers["x-forwarded-proto"] === "https" || !local;
}

function writeHead(request, response, status, headers) {
  response.writeHead(status, {
    ...responseHeaders,
    ...(shouldSendHsts(request) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    ...headers,
  });
}

function send(request, response, status, body = "", type = "text/plain; charset=utf-8", headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  writeHead(request, response, status, {
    ...(status === 204 ? {} : { "Content-Type": type, "Content-Length": payload.byteLength }),
    ...headers,
  });
  response.end(request.method === "HEAD" ? undefined : payload);
}

function isCloudflareRequest(request) {
  const forwarded = request.headers["cf-connecting-ip"];
  return trustCloudflare && typeof forwarded === "string" && isIP(forwarded) !== 0;
}

function isSameOrigin(request) {
  const fetchSite = request.headers["sec-fetch-site"];
  if (fetchSite === "cross-site" || fetchSite === "same-site") return false;

  const origin = request.headers.origin;
  if (origin === undefined) return true;
  const https = request.socket.encrypted
    || (isCloudflareRequest(request) && request.headers["x-forwarded-proto"] === "https");
  try {
    return Boolean(request.headers.host)
      && origin === new URL(`${https ? "https" : "http"}://${request.headers.host}`).origin;
  } catch {
    return false;
  }
}

async function readJson(request) {
  if (Number(request.headers["content-length"]) > maxJsonBytes) {
    return { error: "too_large" };
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxJsonBytes) return { error: "too_large" };
    chunks.push(chunk);
  }
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { error: "invalid_json" };
  }
}

function sendJson(request, response, status, body, headers) {
  send(request, response, status, JSON.stringify(body), "application/json; charset=utf-8", headers);
}

function createMeetingEvents() {
  const streams = new Set();
  let closed = false;

  function write(response, message) {
    if (response.destroyed || response.writableEnded) {
      streams.delete(response);
    } else if (!response.write(message)) {
      // Slow clients can reconnect and fetch the current snapshot without an event backlog.
      streams.delete(response);
      response.destroy();
    }
  }

  function broadcast(message) {
    for (const response of streams) write(response, message);
  }

  const heartbeat = setInterval(() => broadcast(": heartbeat\n\n"), meetingHeartbeatMs);
  heartbeat.unref();

  return {
    subscribe(request, response) {
      if (!isSameOrigin(request)) {
        sendJson(request, response, 403, { error: "forbidden_origin" });
        return;
      }
      if (closed || streams.size >= maxMeetingStreams) {
        sendJson(request, response, 503, { error: "stream_unavailable" }, { "Retry-After": "2" });
        return;
      }

      writeHead(request, response, 200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-cache, no-transform",
        "X-Accel-Buffering": "no",
      });
      streams.add(response);
      const unsubscribe = () => streams.delete(response);
      response.once("close", unsubscribe);
      response.once("error", unsubscribe);
      write(response, ": connected\nretry: 2000\n\n");
    },
    notify() {
      broadcast("event: meetings\ndata: {}\n\n");
    },
    close() {
      closed = true;
      clearInterval(heartbeat);
      for (const response of streams) response.end();
      streams.clear();
    },
  };
}

async function handleMeetings(request, response, pathname, meetings, events) {
  const { method } = request;
  if (pathname === "/api/meetings/events" && method === "GET") {
    events.subscribe(request, response);
    return;
  }
  if (pathname === "/api/meetings") {
    if (method === "GET" || method === "HEAD") {
      sendJson(request, response, 200, { meetings: meetings.list() });
    } else {
      sendJson(request, response, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" });
    }
    return;
  }

  const id = pathname.slice("/api/meetings/".length);
  if (!meetingIdPattern.test(id)) {
    sendJson(request, response, 404, { error: "not_found" });
    return;
  }
  if (method !== "PUT" && method !== "DELETE") {
    sendJson(request, response, 405, { error: "method_not_allowed" }, { Allow: "PUT, DELETE" });
    return;
  }
  if (!isSameOrigin(request)) {
    sendJson(request, response, 403, { error: "forbidden_origin" });
    return;
  }
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    sendJson(request, response, 415, { error: "unsupported_media" });
    return;
  }
  const { body, error } = await readJson(request);
  if (error === "too_large") {
    request.resume();
    sendJson(request, response, 413, { error }, { Connection: "close" });
    return;
  }
  if (error) {
    sendJson(request, response, 400, { error });
    return;
  }

  const input = method === "PUT" ? readMeeting(body, id) : isVersion(body?.version);
  if (!input) {
    sendJson(request, response, 400, { error: "invalid_meeting" });
    return;
  }
  const outcome = method === "PUT" ? meetings.put(input) : meetings.remove(id, body.version);
  if (outcome.error) {
    sendJson(request, response, outcome.error === "not_found" ? 404 : 409, outcome);
    return;
  }
  if (method === "PUT") {
    sendJson(request, response, 200, outcome);
  } else {
    send(request, response, 204);
  }
  events.notify();
}

async function handle(request, response, files, meetings, events) {
  const url = new URL(request.url, "http://local");
  const readOnly = request.method === "GET" || request.method === "HEAD";

  if (isCloudflareRequest(request) && request.headers["x-forwarded-proto"] === "http") {
    const host = request.headers.host ?? "";
    if (!readOnly || !/^[\w.-]+(?::\d+)?$/.test(host)) {
      send(request, response, 403, "HTTPS 연결이 필요합니다.");
      return;
    }
    const secured = new URL(`https://${host}`);
    secured.pathname = url.pathname;
    secured.search = url.search;
    send(request, response, 308, "", undefined, { Location: secured.href });
    return;
  }

  if (url.pathname === "/api/meetings" || url.pathname.startsWith("/api/meetings/")) {
    await handleMeetings(request, response, url.pathname, meetings, events);
    return;
  }
  if (!readOnly) {
    send(request, response, 405, "허용되지 않는 요청입니다.", undefined, { Allow: "GET, HEAD" });
    return;
  }
  if (url.pathname === "/healthz") {
    send(request, response, 200, "ok\n");
    return;
  }
  if (url.pathname === "/login") {
    send(request, response, 302, "", undefined, { Location: "/" });
    return;
  }

  const file = files.get(url.pathname);
  if (!file) {
    send(request, response, 404, "페이지를 찾을 수 없습니다.");
    return;
  }
  send(request, response, 200, file.body, file.type);
}

try {
  const files = loadPages();
  const meetings = openMeetingDatabase();
  const events = createMeetingEvents();
  const http = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (request, response) => {
    try {
      await handle(request, response, files, meetings, events);
    } catch (error) {
      if (response.writableEnded || response.destroyed) return;
      if (response.headersSent) response.end();
      else if (request.url?.startsWith("/api/")) sendJson(request, response, 500, { error: "server_error" });
      else send(request, response, 500, "요청을 처리하지 못했습니다.");
      console.error("HTTP 요청 처리 오류:", error.code ?? error.name);
    }
  });
  http.on("error", (error) => {
    console.error(`HTTP 서버를 시작하지 못했습니다 (${error.code ?? "UNKNOWN"}).`);
    process.exitCode = 1;
  });
  http.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? "127.0.0.1", () => {
    console.log(`HTTP 서버가 포트 ${http.address().port}에서 실행 중입니다.`);
  });
  http.once("close", () => {
    events.close();
    meetings.close();
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      events.close();
      http.close();
    });
  }
} catch {
  console.error("앱 파일이나 회의 데이터베이스를 열지 못했습니다.");
  process.exitCode = 1;
}
