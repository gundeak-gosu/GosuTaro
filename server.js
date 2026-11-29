"use strict";
/**
 * 고수랩(GosuLab) 서버 — Hostinger Node.js Web App 진입 파일.
 *
 *   /            → 허브 (apps/hub)
 *   /tarot/      → 타로 (apps/tarot)
 *   /minerush/   → 마인러시 (apps/minerush)
 *   /ppopgi/     → 뽑기판 (apps/ppopgi)
 *   /api/*       → 게임 API (routes/)
 *   /.netlify/functions/<이름> → 타로 서버 함수 (예전 Netlify Functions 코드를 그대로 실행)
 *
 * 정적 파일은 허용목록(apps/<앱>/ 과 assets/, ads.txt)만 서빙한다. 소스·설정·문서·백업은 절대 노출 안 함.
 * 비밀값(DB 비밀번호, API 키 등)은 전부 hPanel 환경변수로만 받는다. 이 파일/저장소에는 없다.
 */
const fs = require("fs");
const path = require("path");
const express = require("express");
const { createLimiter } = require("./lib/ratelimit");

const ROOT = __dirname;
const APPS_DIR = path.join(ROOT, "apps");
const APP_NAMES = ["tarot", "minerush", "ppopgi"]; // 허브(/) 외의 앱들

const FUNCTIONS = new Set([
  "gemini-reading",
  "toss-confirm",
  "auth-email",
  "auth-google",
  "auth-kakao",
  "auth-naver-callback",
  "auth-logout",
  "journal-add",
  "progress-save",
  "session-refresh",
]);

const app = express();
app.disable("x-powered-by");
app.set("strict routing", true); // /tarot 와 /tarot/ 를 구분(안 그러면 리다이렉트 루프)
// 프록시 뒤에서 실제 접속자 IP를 얻기 위한 신뢰 홉 수(레이트리밋이 이 IP를 쓴다).
// Hostinger 앞단 구성이 다르면 환경변수 TRUST_PROXY_HOPS 로 조정한다.
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS ?? 1));

/* 공통 보안 헤더 */
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("X-Frame-Options", "SAMEORIGIN");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (req.secure) res.set("Strict-Transport-Security", "max-age=15552000");
  next();
});

/* 상태 확인 (정보 노출 없음) */
app.get("/health", (req, res) => res.json({ ok: true }));
app.get("/__ip", (req, res) => res.json({ ip: req.ip, ips: req.ips, xff: req.headers["x-forwarded-for"] || null, proto: req.protocol })); // TEMP 진단 (확인 후 삭제)

/* ───── 게임 API (routes/*.js 가 있으면 연결) ───── */
const apiLimiter = createLimiter({ windowMs: 60_000, max: 600 }); // IP당 분당 600회(폴링 포함 여유치)
// 실시간 폴링(/api/rt)은 자체 한도를 쓴다(routes/rt.js)
app.use("/api", (req, res, next) => (req.path.startsWith("/rt/") ? next() : apiLimiter.middleware(req, res, next)));
for (const name of ["ppopgi", "minerush", "rt"]) {
  const file = path.join(ROOT, "routes", `${name}.js`);
  if (fs.existsSync(file)) app.use(`/api/${name}`, require(file));
}
app.use("/api", (req, res) => res.status(404).json({ ok: false, error: "not_found" }));

/* ───── 예전 Netlify Functions 호환 어댑터 (타로) ───── */
app.all(
  "/.netlify/functions/:name",
  express.text({ type: () => true, limit: "32kb" }),
  async (req, res) => {
    const name = req.params.name;
    if (!FUNCTIONS.has(name)) return res.status(404).json({ error: "Not found" });

    let handler;
    try {
      handler = require(path.join(ROOT, "netlify", "functions", `${name}.js`)).handler;
    } catch (err) {
      console.error("function load error", name, err.message);
      return res.status(500).json({ error: "서버 오류가 발생했습니다." });
    }

    const event = {
      httpMethod: req.method,
      // 클라이언트가 보낸 x-nf-client-connection-ip 는 믿지 않고 서버가 계산한 IP로 덮어쓴다.
      headers: { ...req.headers, "x-nf-client-connection-ip": req.ip },
      body: typeof req.body === "string" && req.body.length ? req.body : null,
      queryStringParameters: { ...req.query },
      path: req.path,
    };

    try {
      const result = await handler(event);
      res.status(result.statusCode || 200);
      for (const [key, value] of Object.entries(result.headers || {})) res.set(key, value);
      res.send(result.body ?? "");
    } catch (err) {
      console.error("function error", name, err.message);
      res.status(500).json({ error: "서버 오류가 발생했습니다." });
    }
  }
);

/* ───── 정적 파일 (허용목록) ───── */
function sendApp(name) {
  const file = path.join(APPS_DIR, name, "index.html");
  return (req, res) => {
    res.set("Cache-Control", "no-cache");
    res.sendFile(file, { dotfiles: "deny" }, (err) => {
      if (err && !res.headersSent) res.status(404).type("text/plain").send("Not found");
    });
  };
}

// 허브
app.get("/", sendApp("hub"));
app.get("/index.html", (req, res) => res.redirect(301, "/"));

app.get("/ads.txt", (req, res) => {
  res.type("text/plain");
  res.sendFile(path.join(ROOT, "ads.txt"), { dotfiles: "deny" });
});

// 카드 원본 스캔본 폴더는 서비스용이 아니다.
app.use("/assets/cards-source", (req, res) => res.status(404).end());
const assetsStatic = express.static(path.join(ROOT, "assets"), { dotfiles: "ignore", index: false, maxAge: "7d" });
app.use("/assets", assetsStatic);
app.use("/tarot/assets", assetsStatic); // 타로 index.html 이 상대경로(assets/...)로 카드 이미지를 부른다

// 각 앱: /<앱> → /<앱>/ 정규화, /<앱>/ → index.html, 그 외 파일은 apps/<앱>/ 안의 것만
for (const name of APP_NAMES) {
  if (!fs.existsSync(path.join(APPS_DIR, name))) continue;
  app.get(`/${name}`, (req, res) => {
    const q = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
    res.redirect(301, `/${name}/${q}`);
  });
  app.get(`/${name}/`, sendApp(name));
  app.use(`/${name}`, express.static(path.join(APPS_DIR, name), { dotfiles: "ignore", index: false, maxAge: "1h" }));
}

/* 나머지는 전부 404 */
app.use((req, res) => res.status(404).type("text/plain").send("Not found"));

/* 오류는 스택/내부 정보를 노출하지 않는다 */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") return res.status(413).json({ ok: false, error: "too_large" });
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ ok: false, error: "bad_request" });
  console.error("unhandled error", err && err.message);
  res.status(500).json({ error: "서버 오류가 발생했습니다." });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`GosuLab listening on ${port}`));

// DB 환경변수가 있으면 시작할 때 테이블을 자동 생성한다(이미 있으면 아무 일도 안 함).
const db = require("./netlify/functions/_lib/db");
if (db.isConfigured()) {
  db.ensureSchema()
    .then((n) => console.log(`DB schema ready (${n} statements)`))
    .catch((err) => console.error("DB schema setup failed:", err.message));
}
