const {
  isConfigured,
  findEmailUser,
  createEmailUser,
  hashPassword,
  verifyPassword,
  buildSessionBundle,
} = require("./_lib/db");

const MAX_BODY_BYTES = 4_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 8; // 무차별 대입 방지

const buckets = new Map();

// 계정별 로그인 실패 제한 — IP 기준 제한이 우회돼도(프록시 IP 오인 등) 한 계정에 대한 무차별 대입을 막는다.
const FAIL_WINDOW_MS = 15 * 60_000;
const MAX_FAILS_PER_ACCOUNT = 8;
const failedLogins = new Map();

function accountLocked(email) {
  const f = failedLogins.get(email);
  if (!f) return false;
  if (Date.now() > f.resetAt) {
    failedLogins.delete(email);
    return false;
  }
  return f.count >= MAX_FAILS_PER_ACCOUNT;
}

function recordFailure(email) {
  const now = Date.now();
  const f = failedLogins.get(email);
  if (!f || now > f.resetAt) failedLogins.set(email, { count: 1, resetAt: now + FAIL_WINDOW_MS });
  else f.count += 1;
  if (failedLogins.size > 5000) failedLogins.clear(); // 메모리 폭주 방지
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
    body: JSON.stringify(body),
  };
}

function clientIp(event) {
  return (
    event.headers["x-nf-client-connection-ip"] ||
    event.headers["client-ip"] ||
    event.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function rateLimited(ip) {
  const now = Date.now();
  const bucket = buckets.get(ip) || { count: 0, resetAt: now + WINDOW_MS };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + WINDOW_MS;
  }
  bucket.count += 1;
  buckets.set(ip, bucket);
  return bucket.count > MAX_REQUESTS_PER_WINDOW;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return json(405, { error: "POST 요청만 허용됩니다." });
  }
  if (!isConfigured()) {
    return json(500, { error: "서버에 DB 설정이 되어 있지 않습니다." });
  }
  if (rateLimited(clientIp(event))) {
    return json(429, { error: "요청이 너무 많습니다. 잠시 후 다시 시도해주세요." });
  }
  if (!event.body || event.body.length > MAX_BODY_BYTES) {
    return json(400, { error: "요청이 너무 큽니다." });
  }

  let payload;
  try {
    payload = JSON.parse(event.body);
  } catch {
    return json(400, { error: "올바르지 않은 요청입니다." });
  }

  const action = payload.action === "signup" ? "signup" : "login";
  const email = String(payload.email || "").trim().toLowerCase().slice(0, 200);
  const password = String(payload.password || "");
  if (!email || !password) return json(400, { error: "이메일과 비밀번호를 입력해주세요." });
  if (password.length > 200) return json(400, { error: "비밀번호가 너무 깁니다." });

  try {
    const user = await findEmailUser(email);

    if (action === "signup") {
      if (user) return json(409, { error: "이미 가입된 이메일이에요." });
      if (password.length < 6) return json(400, { error: "비밀번호는 6자 이상이어야 해요." });

      const name = String(payload.name || "").trim().slice(0, 80) || email.split("@")[0];
      const sign = String(payload.sign || "").slice(0, 40);
      const birth = String(payload.birth || "").slice(0, 20);
      const { hash, salt } = await hashPassword(password);

      let created;
      try {
        created = await createEmailUser({ email, name, sign, birth, passwordHash: hash, passwordSalt: salt });
      } catch (err) {
        if (err && err.code === "ER_DUP_ENTRY") return json(409, { error: "이미 가입된 이메일이에요." });
        throw err;
      }
      return json(200, await buildSessionBundle(created));
    }

    // action === "login"
    if (accountLocked(email)) {
      return json(429, { error: "로그인 시도가 너무 많아요. 15분 뒤에 다시 시도해주세요." });
    }
    if (!user) return json(404, { error: "가입된 계정을 찾을 수 없어요." });
    const ok = await verifyPassword(password, user.password_salt, user.password_hash);
    if (!ok) {
      recordFailure(email);
      return json(401, { error: "비밀번호가 올바르지 않아요." });
    }
    failedLogins.delete(email);

    return json(200, await buildSessionBundle(user));
  } catch (error) {
    console.error("Email auth error", error.message);
    return json(502, { error: "로그인 처리에 실패했습니다." });
  }
};
