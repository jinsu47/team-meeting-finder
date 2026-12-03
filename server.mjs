import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { isIP } from "node:net";

const trustCloudflare = process.env.TRUST_CLOUDFLARE === "1";
const responseHeaders = {
  "Cache-Control": "no-store, max-age=0",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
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
    ["/app.js", loadFile("./app.js", javascript)],
    ["/assets/calendar.svg", loadFile("./assets/calendar.svg", "image/svg+xml")],
  ]);
}

function shouldSendHsts(request) {
  const authority = request.headers.host ?? "";
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(authority);
  return request.socket.encrypted || request.headers["x-forwarded-proto"] === "https" || !local;
}

function send(request, response, status, body = "", type = "text/plain; charset=utf-8", headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, {
    ...responseHeaders,
    ...(shouldSendHsts(request) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    "Content-Type": type,
    "Content-Length": payload.byteLength,
    ...headers,
  });
  response.end(request.method === "HEAD" ? undefined : payload);
}

function isCloudflareHttp(request) {
  const forwarded = request.headers["cf-connecting-ip"];
  return trustCloudflare && request.headers["x-forwarded-proto"] === "http"
    && typeof forwarded === "string" && isIP(forwarded) !== 0;
}

function handle(request, response, files) {
  const url = new URL(request.url, "http://local");
  const readOnly = request.method === "GET" || request.method === "HEAD";

  if (isCloudflareHttp(request)) {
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
  const http = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (request, response) => {
    try {
      handle(request, response, files);
    } catch {
      if (response.writableEnded || response.destroyed) return;
      if (response.headersSent) response.end();
      else send(request, response, 500, "요청을 처리하지 못했습니다.");
    }
  });
  http.on("error", (error) => {
    console.error(`HTTP 서버를 시작하지 못했습니다 (${error.code ?? "UNKNOWN"}).`);
    process.exitCode = 1;
  });
  http.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? "127.0.0.1", () => {
    console.log(`HTTP 서버가 포트 ${http.address().port}에서 실행 중입니다.`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => http.close());
} catch {
  console.error("앱 파일을 불러오지 못했습니다.");
  process.exitCode = 1;
}
