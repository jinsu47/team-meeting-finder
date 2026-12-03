import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt);
const sessionLength = 12 * 60 * 60;
const cookieName = "meeting_session";
const loginWindow = 10 * 60 * 1000;
const maxAttempts = 8;
const maxTrackedClients = 4096;
const maxSessions = 512;
const maxParallelChecks = 4;
const maxFormBytes = 4096;
const trustCloudflare = process.env.TRUST_CLOUDFLARE === "1";
const secureCookies = process.env.COOKIE_SECURE === "1";

const responseHeaders = {
  "Cache-Control": "no-store, max-age=0",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
};

const logoutForm = '<form action="/logout" method="post" class="logout-form"><button type="submit" class="button button-secondary">로그아웃</button></form>';
const invalidMessage = "아이디 또는 비밀번호를 확인하세요.";
const limitedMessage = "로그인 시도가 많습니다. 잠시 후 다시 시도하세요.";

function projectFile(path) {
  return new URL(path, import.meta.url);
}

function loadLoginSecret() {
  const path = process.env.LOGIN_SECRET_FILE || projectFile("./private/auth.json");
  const { username, salt, digest } = JSON.parse(readFileSync(path, "utf8"));
  if (typeof username !== "string" || username.length < 1 || username.length > 128
      || typeof salt !== "string" || !/^(?:[a-f0-9]{2}){16,64}$/i.test(salt)
      || typeof digest !== "string" || !/^[a-f0-9]{128}$/i.test(digest)) {
    throw new Error("Invalid login configuration");
  }
  return { username: hashUsername(username), salt: Buffer.from(salt, "hex"), digest: Buffer.from(digest, "hex") };
}

function hashUsername(value) {
  return createHash("sha256").update(value, "utf8").digest();
}

function loadFile(path, type) {
  return { type, body: readFileSync(projectFile(path)) };
}

function loadPages() {
  const login = readFileSync(projectFile("./login.html"), "utf8");
  const index = readFileSync(projectFile("./index.html"), "utf8").replace("<!-- hosted-logout -->", logoutForm);
  const stylesheet = "text/css; charset=utf-8";
  const javascript = "text/javascript; charset=utf-8";
  const html = "text/html; charset=utf-8";
  const main = { type: html, body: Buffer.from(index) };
  const privateFiles = new Map([
    ["/", main],
    ["/index.html", main],
    ["/styles.css", loadFile("./styles.css", stylesheet)],
    ["/scheduler.js", loadFile("./scheduler.js", javascript)],
    ["/meeting-store.js", loadFile("./meeting-store.js", javascript)],
    ["/app.js", loadFile("./app.js", javascript)],
    ["/assets/calendar.svg", loadFile("./assets/calendar.svg", "image/svg+xml")],
  ]);
  return { login, loginStyle: loadFile("./login.css", stylesheet), privateFiles };
}

function usesSecureCookie(request) {
  const authority = request.headers.host ?? "";
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(authority);
  return secureCookies || request.socket.encrypted || request.headers["x-forwarded-proto"] === "https" || !local;
}

function send(request, response, status, body = "", type = "text/plain; charset=utf-8", headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, {
    ...responseHeaders,
    ...(usesSecureCookie(request) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    "Content-Type": type,
    "Content-Length": payload.byteLength,
    ...headers,
  });
  response.end(request.method === "HEAD" ? undefined : payload);
}

function redirect(request, response, location, cookie) {
  const headers = { Location: location };
  if (cookie) headers["Set-Cookie"] = cookie;
  send(request, response, 303, "", undefined, headers);
}

function sessionCookie(request, value, age) {
  const secure = usesSecureCookie(request) ? "; Secure" : "";
  return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
}

function sessionToken(request) {
  for (const cookie of (request.headers.cookie ?? "").split(";")) {
    const pair = cookie.trim();
    if (!pair.startsWith(`${cookieName}=`)) continue;
    const token = pair.slice(cookieName.length + 1);
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  }
  return null;
}

function sameOriginPost(request) {
  const site = request.headers["sec-fetch-site"];
  if (site === "cross-site" || site === "same-site") return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    const { protocol, host } = new URL(origin);
    return (protocol === "http:" || protocol === "https:") && host === request.headers.host;
  } catch {
    return false;
  }
}

function cloudflareClient(request) {
  const forwarded = request.headers["cf-connecting-ip"];
  return trustCloudflare && typeof forwarded === "string" && isIP(forwarded) ? forwarded : null;
}

async function readLoginForm(request) {
  if (Number(request.headers["content-length"]) > maxFormBytes) {
    request.resume();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxFormBytes) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function clearExpired(records, now) {
  for (const [key, entry] of records) {
    if (entry.expires <= now) records.delete(key);
  }
}

function createHandler(secret, { login, loginStyle, privateFiles }) {
  const sessions = new Map();
  const attempts = new Map();
  let activeChecks = 0;

  function renderLogin(request, response, status = 200, message = "", headers = {}) {
    const error = message ? `<p class="login-error" role="alert">${message}</p>` : "";
    send(request, response, status, login.replace("<!-- login-error -->", error), "text/html; charset=utf-8", headers);
  }

  async function checkLogin(request, response, token) {
    const contentType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    if (contentType !== "application/x-www-form-urlencoded") {
      send(request, response, 415, "지원하지 않는 요청 형식입니다.");
      return;
    }
    const fields = await readLoginForm(request);
    if (!fields) {
      send(request, response, 413, "요청이 너무 큽니다.", undefined, { Connection: "close" });
      return;
    }

    const key = cloudflareClient(request) ?? request.socket.remoteAddress;
    const now = Date.now();
    const oldAttempt = attempts.get(key);
    const attempt = oldAttempt?.expires > now ? oldAttempt : { count: 0, expires: now + loginWindow };
    const retryAfter = Math.max(1, Math.ceil((attempt.expires - now) / 1000));
    if (attempt.count >= maxAttempts || activeChecks >= maxParallelChecks) {
      renderLogin(request, response, 429, limitedMessage, { "Retry-After": activeChecks >= maxParallelChecks ? 1 : retryAfter });
      return;
    }
    if (!oldAttempt && attempts.size >= maxTrackedClients) {
      clearExpired(attempts, now);
      if (attempts.size >= maxTrackedClients) {
        renderLogin(request, response, 429, limitedMessage, { "Retry-After": 60 });
        return;
      }
    }
    attempt.count++;
    attempts.set(key, attempt);

    const usernames = fields.getAll("username");
    const passwords = fields.getAll("password");
    if (usernames.length !== 1 || passwords.length !== 1 || !usernames[0] || !passwords[0]) {
      renderLogin(request, response, 401, invalidMessage);
      return;
    }

    activeChecks++;
    let digest;
    try {
      digest = await deriveKey(passwords[0], secret.salt, 64);
    } finally {
      activeChecks--;
    }
    const correctName = timingSafeEqual(hashUsername(usernames[0]), secret.username);
    const correctPassword = timingSafeEqual(digest, secret.digest);
    if (!correctName || !correctPassword) {
      renderLogin(request, response, 401, invalidMessage);
      return;
    }

    attempts.delete(key);
    if (token) sessions.delete(token);
    clearExpired(sessions, now);
    if (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value);
    const next = randomBytes(32).toString("hex");
    sessions.set(next, { expires: now + sessionLength * 1000 });
    redirect(request, response, "/", sessionCookie(request, next, sessionLength));
  }

  return async function handle(request, response) {
    const url = new URL(request.url, "http://local");
    const path = url.pathname;
    const get = request.method === "GET" || request.method === "HEAD";
    if (cloudflareClient(request) && request.headers["x-forwarded-proto"] === "http") {
      const host = request.headers.host ?? "";
      if (!get || !/^[\w.-]+(?::\d+)?$/.test(host)) {
        send(request, response, 403, "HTTPS 연결이 필요합니다.");
        return;
      }
      const secured = new URL(`https://${host}`);
      secured.pathname = url.pathname;
      secured.search = url.search;
      send(request, response, 308, "", undefined, { Location: secured.href });
      return;
    }
    if (path === "/healthz" && get) {
      send(request, response, 200, "ok\n");
      return;
    }
    if (path === "/login.css" && get) {
      send(request, response, 200, loginStyle.body, loginStyle.type);
      return;
    }

    const token = sessionToken(request);
    const session = sessions.get(token);
    const signedIn = session?.expires > Date.now();
    if (session && !signedIn) sessions.delete(token);

    if (path === "/login" || path === "/logout") {
      if (get && path === "/login") {
        if (signedIn) redirect(request, response, "/");
        else renderLogin(request, response);
        return;
      }
      if (request.method !== "POST") {
        send(request, response, 405, "허용되지 않는 요청입니다.", undefined, { Allow: path === "/login" ? "GET, HEAD, POST" : "POST" });
        return;
      }
      if (!sameOriginPost(request)) {
        send(request, response, 403, "허용되지 않는 요청입니다.");
        return;
      }
      if (path === "/logout") {
        request.resume();
        if (token) sessions.delete(token);
        redirect(request, response, "/login", sessionCookie(request, "", 0));
      } else {
        await checkLogin(request, response, token);
      }
      return;
    }

    const file = privateFiles.get(path);
    if (!file) {
      send(request, response, 404, "페이지를 찾을 수 없습니다.");
      return;
    }
    if (!get) {
      send(request, response, 405, "허용되지 않는 요청입니다.", undefined, { Allow: "GET, HEAD" });
      return;
    }
    if (!signedIn) {
      if (path === "/" || path === "/index.html") redirect(request, response, "/login");
      else send(request, response, 401, "로그인이 필요합니다.");
      return;
    }
    send(request, response, 200, file.body, file.type);
  };
}

try {
  const handle = createHandler(loadLoginSecret(), loadPages());
  const http = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (request, response) => {
    handle(request, response).catch(() => {
      if (response.writableEnded || response.destroyed) return;
      if (response.headersSent) response.end();
      else send(request, response, 500, "요청을 처리하지 못했습니다.");
    });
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
  console.error("로그인 설정 또는 앱 파일을 불러오지 못했습니다.");
  process.exitCode = 1;
}
