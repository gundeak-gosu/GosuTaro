"use strict";
/**
 * 배포 전 로컬 스모크 테스트 — DB 없이 server.js 의 라우팅/보안 동작을 확인한다.
 *   npm run smoke
 * 확인 항목: 정적 파일 허용목록(소스·설정·백업 비노출), 보안 헤더, 함수 어댑터 동작, 에러 응답 형태.
 * (DB를 쓰는 실제 로그인/일지 흐름은 MariaDB가 있어야 하므로 별도로 확인한다.)
 */
const { spawn } = require("child_process");
const http = require("http");
const path = require("path");

const PORT = 3917;
const ROOT = path.join(__dirname, "..");

function request(method, p, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, method, path: p, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`);
  if (!ok) failures += 1;
}

async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await request("GET", "/health");
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server did not start");
}

(async () => {
  // DB/키 환경변수를 비운 채로 실행 (미설정 상태의 방어 동작도 함께 확인)
  const env = { ...process.env, PORT: String(PORT) };
  for (const k of ["DB_NAME", "DB_USER", "DB_PASSWORD", "DB_HOST", "GEMINI_API_KEY"]) delete env[k];
  const child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.on("data", () => {});

  try {
    await waitUp();

    // ── 서빙되어야 하는 것
    let r = await request("GET", "/");
    check("GET / → 허브 200 html", r.status === 200 && /<title>고수랩/.test(r.body), `status ${r.status}`);
    check("허브에 DB 접속정보/키 없음", !/DB_PASSWORD|service_role|SUPABASE_SERVICE/i.test(r.body));
    r = await request("GET", "/tarot/");
    check("GET /tarot/ → 타로 200 html", r.status === 200 && /<title>Mystic Tarot/.test(r.body), `status ${r.status}`);
    check("타로 index.html 에 DB 접속정보/키 없음", !/DB_PASSWORD|service_role|SUPABASE_SERVICE/i.test(r.body));
    r = await request("GET", "/tarot");
    check("/tarot → /tarot/ 301", r.status === 301 && r.headers.location === "/tarot/", `status ${r.status}`);
    r = await request("GET", "/index.html");
    check("/index.html → / 301", r.status === 301 && r.headers.location === "/", `status ${r.status}`);
    r = await request("GET", "/assets/cards/major-00.jpg");
    check("카드 이미지 200 jpeg", r.status === 200 && /image\/jpeg/.test(r.headers["content-type"] || ""), `status ${r.status}`);
    r = await request("GET", "/tarot/assets/cards/major-00.jpg");
    check("/tarot/assets 카드 이미지 200 jpeg", r.status === 200 && /image\/jpeg/.test(r.headers["content-type"] || ""), `status ${r.status}`);
    r = await request("GET", "/ads.txt");
    check("ads.txt 200", r.status === 200 && /google\.com/.test(r.body), `status ${r.status}`);
    r = await request("GET", "/health");
    check("/health 200 {ok:true}", r.status === 200 && r.body === '{"ok":true}', r.body);

    // ── 뽑기판
    r = await request("GET", "/ppopgi/");
    check("GET /ppopgi/ → 200 html", r.status === 200 && /<title>뽑기판/.test(r.body), `status ${r.status}`);
    check("뽑기판에 Supabase 흔적 없음", !/supabase|SB_KEY|sb_publishable/i.test(r.body));
    r = await request("GET", "/api/ppopgi/version");
    check("DB 미설정 /api/ppopgi/version → 503 JSON", r.status === 503 && /db_unavailable/.test(r.body), `${r.status} ${r.body}`);
    r = await request("POST", "/api/ppopgi/games", { body: "{bad json", headers: { "content-type": "application/json" } });
    check("DB 미설정 POST /api/ppopgi/games → 503 (본문 검사 전에 차단)", r.status === 503, `status ${r.status}`);

    // ── 마인러시
    r = await request("GET", "/minerush/");
    check("GET /minerush/ → 200 html", r.status === 200 && /<title>/.test(r.body), `status ${r.status}`);
    check("마인러시에 Supabase 흔적 없음", !/supabase|SB_KEY|sb_publishable/i.test(r.body));
    r = await request("GET", "/minerush/rt-shim.js");
    check("rt-shim.js 서빙", r.status === 200 && /GosuRT/.test(r.body), `status ${r.status}`);
    r = await request("POST", "/api/minerush/rpc/mr_login", { body: "{}", headers: { "content-type": "application/json" } });
    check("DB 미설정 mr_login → 503", r.status === 503, `status ${r.status}`);
    r = await request("GET", "/api/minerush/scores?mode=daily");
    check("DB 미설정 scores → 503", r.status === 503, `status ${r.status}`);
    const K1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", K2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const poll = async (body) => { const x = await request("POST", "/api/rt/poll", { body: JSON.stringify(body), headers: { "content-type": "application/json" } }); return { status: x.status, j: JSON.parse(x.body || "{}") }; };
    let p1 = await poll({ ch: "mr-room-SMOKE", key: K1, state: { nick: "a" } });
    check("rt: 첫 폴링 ok(DB 없이 동작)", p1.status === 200 && p1.j.ok === true, JSON.stringify(p1));
    let p2 = await poll({ ch: "mr-room-SMOKE", key: K2, state: { nick: "b" } });
    check("rt: 두 번째 참가자가 서로 보임", Object.keys(p2.j.presence || {}).length === 2, JSON.stringify(p2.j));
    await poll({ ch: "mr-room-SMOKE", key: K1, since: p1.j.seq, send: [{ event: "start", payload: { game: { id: 1 } } }] });
    let p3 = await poll({ ch: "mr-room-SMOKE", key: K2, since: p2.j.seq });
    check("rt: 방송 이벤트 전달", p3.j.events && p3.j.events.length === 1 && p3.j.events[0].event === "start", JSON.stringify(p3.j));
    p3 = await poll({ ch: "../x", key: K2 });
    check("rt: 잘못된 채널 → 400", p3.status === 400, JSON.stringify(p3));
    r = await request("POST", "/api/rt/poll", { body: "{bad", headers: { "content-type": "application/json" } });
    check("rt: 깨진 JSON → 400", r.status === 400, `status ${r.status}`);

    // ── 절대 노출되면 안 되는 것
    const blocked = [
      "/server.js",
      "/lib/ratelimit.js",
      "/routes/ppopgi.js",
      "/apps/tarot/index.html",
      "/apps/hub/index.html",
      "/tarot/server.js",
      "/tarot/%2e%2e/server.js",
      "/tarot/..%2fserver.js",
      "/api/nope",
      "/package.json",
      "/package-lock.json",
      "/netlify/functions/auth-email.js",
      "/netlify/functions/_lib/db.js",
      "/netlify.toml",
      "/db/schema.mariadb.sql",
      "/design.md",
      "/README.md",
      "/UPLOAD_GUIDE_KO.md",
      "/.git/config",
      "/.gitignore",
      "/.env",
      "/scripts/smoke-test.js",
      "/assets/cards-source/raw/major-00.jpg",
      "/assets/%2e%2e/server.js",
      "/assets/..%2fserver.js",
      "/node_modules/express/package.json",
      "/db_cluster-04-08-2026@19-33-38.backup.gz",
    ];
    for (const p of blocked) {
      r = await request("GET", p);
      check(`차단: ${p}`, r.status === 404 || r.status === 403 || r.status === 400, `status ${r.status}`);
    }

    // ── 보안 헤더
    r = await request("GET", "/");
    check("X-Content-Type-Options: nosniff", r.headers["x-content-type-options"] === "nosniff");
    check("X-Frame-Options 설정", Boolean(r.headers["x-frame-options"]));
    check("X-Powered-By 숨김", !r.headers["x-powered-by"]);

    // ── 함수 어댑터
    r = await request("GET", "/.netlify/functions/nope");
    check("없는 함수 이름 → 404", r.status === 404);
    r = await request("GET", "/.netlify/functions/auth-email");
    check("auth-email GET → 405", r.status === 405, `status ${r.status}`);
    r = await request("POST", "/.netlify/functions/auth-email", {
      body: JSON.stringify({ action: "login", email: "a@b.c", password: "123456" }),
      headers: { "content-type": "application/json" },
    });
    let j = {};
    try { j = JSON.parse(r.body); } catch {}
    check("DB 미설정 시 auth-email → 500 JSON(내부정보 없음)", r.status === 500 && typeof j.error === "string" && !/mysql|password|ECONN/i.test(r.body), `${r.status} ${r.body}`);
    r = await request("POST", "/.netlify/functions/gemini-reading", {
      body: JSON.stringify({ question: "x" }),
      headers: { "content-type": "application/json" },
    });
    check("키 미설정 시 gemini-reading → 500 JSON", r.status === 500, `status ${r.status} ${r.body}`);
    r = await request("POST", "/.netlify/functions/auth-logout", { headers: { authorization: "Bearer abc" } });
    check("DB 미설정 auth-logout → 200 (할 일 없음)", r.status === 200, `status ${r.status}`);
    r = await request("POST", "/.netlify/functions/journal-add", { body: "{}", headers: { "content-type": "application/json" } });
    check("DB 미설정 journal-add → 500", r.status === 500, `status ${r.status}`);

    // ── 과대 요청
    r = await request("POST", "/.netlify/functions/auth-email", { body: "x".repeat(100_000), headers: { "content-type": "text/plain" } });
    check("과대 본문 → 413", r.status === 413, `status ${r.status}`);

    // ── 스택트레이스 비노출
    check("서버 stderr 에 예기치 않은 크래시 없음", !/TypeError|ReferenceError|SyntaxError/.test(stderr), stderr.slice(0, 300));
  } catch (e) {
    check("테스트 실행", false, e.message);
  } finally {
    child.kill();
  }

  console.log(failures === 0 ? "\n모두 통과" : `\n${failures}건 실패`);
  process.exit(failures === 0 ? 0 : 1);
})();
