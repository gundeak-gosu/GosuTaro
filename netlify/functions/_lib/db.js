/**
 * MariaDB(Hostinger) 접근 계층 — 예전 _lib/supabase.js(PostgREST)를 대체한다.
 * 접속 정보는 전부 환경변수(hPanel)에서 읽고, 코드·저장소에는 절대 넣지 않는다:
 *   DB_HOST(기본 localhost) · DB_PORT(기본 3306) · DB_NAME · DB_USER · DB_PASSWORD
 * 응답 모양(snake_case 필드, created_at, boolean)은 예전 Supabase 응답과 동일하게 유지해서
 * 클라이언트(index.html의 mergeServerData)를 수정하지 않아도 되게 한다.
 */
const crypto = require("crypto");

const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90일
const TOKEN_RE = /^[a-f0-9]{64}$/;

let pool = null;

function isConfigured() {
  return Boolean(process.env.DB_NAME && process.env.DB_USER && process.env.DB_PASSWORD);
}

function getPool() {
  if (pool) return pool;
  if (!isConfigured()) throw new Error("DB 환경변수(DB_NAME/DB_USER/DB_PASSWORD)가 설정되지 않았습니다.");
  const mysql = require("mysql2/promise");
  pool = mysql.createPool({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT) || 3306,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    charset: "utf8mb4",
    timezone: "Z", // DATETIME을 UTC로 저장/해석 (서버 타임존에 의존하지 않음)
    waitForConnections: true,
    connectionLimit: 4, // 공유호스팅의 동시접속 한도를 넘지 않게 작게
    connectTimeout: 10_000,
  });
  return pool;
}

async function query(sql, params = []) {
  const [rows] = await getPool().query(sql, params);
  return rows;
}

/**
 * 서버 시작 시 테이블을 자동 생성한다(db/schema.mariadb.sql, 전부 IF NOT EXISTS라 여러 번 실행해도 안전).
 * phpMyAdmin에서 직접 실행하지 않아도 되게 하기 위함. DB 계정에 CREATE 권한이 있어야 한다.
 */
async function ensureSchema() {
  const fs = require("fs");
  const path = require("path");
  const file = path.join(__dirname, "..", "..", "..", "db", "schema.mariadb.sql");
  const statements = fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sql of statements) await query(sql);
  return statements.length;
}

/* ───────────── 비밀번호 (Node 내장 scrypt, 솔트별 해시) ───────────── */
function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => (err ? reject(err) : resolve(buf.toString("hex"))));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return { hash: await scrypt(password, salt), salt };
}

async function verifyPassword(password, salt, expectedHash) {
  const a = Buffer.from(await scrypt(password, salt), "hex");
  const b = Buffer.from(String(expectedHash || ""), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ───────────── 사용자 ───────────── */
async function findEmailUser(email) {
  const rows = await query("SELECT * FROM users WHERE provider = 'email' AND provider_user_id = ? LIMIT 1", [email]);
  return rows[0] || null;
}

/** 이미 가입된 이메일이면 err.code === "ER_DUP_ENTRY" 로 던진다. */
async function createEmailUser({ email, name, sign, birth, passwordHash, passwordSalt }) {
  const id = crypto.randomUUID();
  await query(
    "INSERT INTO users (id, provider, provider_user_id, name, email, sign, birth, password_hash, password_salt) VALUES (?, 'email', ?, ?, ?, ?, ?, ?, ?)",
    [id, email, name, email, sign, birth, passwordHash, passwordSalt]
  );
  const rows = await query("SELECT * FROM users WHERE id = ?", [id]);
  return rows[0];
}

async function getUserProfile(userId) {
  const rows = await query("SELECT name, email, sign, birth, provider FROM users WHERE id = ? LIMIT 1", [userId]);
  return rows[0] || null;
}

/* ───────────── 세션 ───────────── */
async function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  await query("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)", [
    token,
    userId,
    new Date(Date.now() + SESSION_TTL_MS),
  ]);
  // 만료된 세션 정리 (로그인할 때마다 가볍게)
  query("DELETE FROM sessions WHERE expires_at < ?", [new Date()]).catch(() => {});
  return token;
}

function tokenFromHeader(authHeader) {
  const token = String(authHeader || "").replace(/^Bearer\s+/i, "").trim();
  return TOKEN_RE.test(token) ? token : null;
}

/** Authorization: Bearer <token> → user_id. 없거나 만료면 null. */
async function resolveSession(authHeader) {
  const token = tokenFromHeader(authHeader);
  if (!token) return null;
  const rows = await query("SELECT user_id FROM sessions WHERE token = ? AND expires_at > ? LIMIT 1", [token, new Date()]);
  return rows[0] ? rows[0].user_id : null;
}

async function deleteSession(authHeader) {
  const token = tokenFromHeader(authHeader);
  if (!token) return;
  await query("DELETE FROM sessions WHERE token = ?", [token]);
}

/* ───────────── 진행 상태 ───────────── */
async function ensureProgress(userId) {
  await query("INSERT IGNORE INTO progress (user_id) VALUES (?)", [userId]);
}

async function getProgress(userId) {
  const rows = await query(
    "SELECT streak, total_readings, today_read, today_date, today_card_key, free_used, premium FROM progress WHERE user_id = ? LIMIT 1",
    [userId]
  );
  const r = rows[0];
  if (!r) return null;
  return { ...r, today_read: Boolean(r.today_read), premium: Boolean(r.premium) };
}

async function saveProgress(userId, p) {
  await query(
    `INSERT INTO progress (user_id, streak, total_readings, today_read, today_date, today_card_key, free_used, premium)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE streak = VALUES(streak), total_readings = VALUES(total_readings),
       today_read = VALUES(today_read), today_date = VALUES(today_date), today_card_key = VALUES(today_card_key),
       free_used = VALUES(free_used), premium = VALUES(premium)`,
    [userId, p.streak, p.totalReadings, p.todayRead ? 1 : 0, p.todayDate, p.todayCardKey, p.freeUsed, p.premium ? 1 : 0]
  );
}

/* ───────────── 일지 ───────────── */
function parseJson(text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function getRecentJournal(userId, limit = 50) {
  const rows = await query(
    `SELECT id, question, spread_name, spread_icon, spread_pos, cards, interpretation, created_at
       FROM journal_entries WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    [userId, Number(limit) || 50]
  );
  return rows.map((r) => ({ ...r, spread_pos: parseJson(r.spread_pos), cards: parseJson(r.cards) }));
}

async function addJournal(userId, e) {
  await query(
    "INSERT INTO journal_entries (user_id, question, spread_name, spread_icon, spread_pos, cards, interpretation) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [
      userId,
      e.question,
      e.spreadName,
      e.spreadIcon,
      e.spreadPos == null ? null : JSON.stringify(e.spreadPos),
      e.cards == null ? null : JSON.stringify(e.cards),
      e.interpretation,
    ]
  );
}

/* ───────────── 로그인 마무리 (모든 로그인 방식 공통) ───────────── */
/** 세션 발급 + progress/journal 조회를 묶어서 반환 */
async function buildSessionBundle(user) {
  await ensureProgress(user.id);
  const token = await createSession(user.id);
  const [progress, journal] = await Promise.all([getProgress(user.id), getRecentJournal(user.id)]);
  return {
    token,
    user: { name: user.name, email: user.email, sign: user.sign, birth: user.birth, loginType: user.provider },
    progress,
    journal,
  };
}

/**
 * 소셜 로그인: 있으면 이름/이메일만 갱신, 없으면 생성.
 * (이미 저장된 별자리/생년월일을 빈 값으로 덮어쓰지 않는다.)
 */
async function finalizeLogin(provider, providerUserId, profile) {
  await query(
    `INSERT INTO users (id, provider, provider_user_id, name, email, sign, birth)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), email = VALUES(email),
       sign = IF(VALUES(sign) <> '', VALUES(sign), sign),
       birth = IF(VALUES(birth) <> '', VALUES(birth), birth)`,
    [
      crypto.randomUUID(),
      provider,
      String(providerUserId),
      profile.name || "",
      profile.email || "",
      profile.sign || "",
      profile.birth || "",
    ]
  );
  const rows = await query("SELECT * FROM users WHERE provider = ? AND provider_user_id = ? LIMIT 1", [
    provider,
    String(providerUserId),
  ]);
  return buildSessionBundle(rows[0]);
}

module.exports = {
  isConfigured,
  getPool,
  query,
  ensureSchema,
  hashPassword,
  verifyPassword,
  findEmailUser,
  createEmailUser,
  getUserProfile,
  createSession,
  resolveSession,
  deleteSession,
  getProgress,
  saveProgress,
  getRecentJournal,
  addJournal,
  buildSessionBundle,
  finalizeLogin,
};
