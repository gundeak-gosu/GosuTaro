"use strict";
/**
 * /api/minerush — 마인러시 계정·점수·비밀번호 찾기 (예전 Supabase RPC/REST/Edge Function 대체).
 *   POST /rpc/:fn    mr_signup · mr_login · mr_logout · mr_get · mr_save · mr_set_email · mr_change_password
 *                    (인자 이름 p_username 등과 응답 모양을 원본 그대로 유지)
 *   POST /scores     점수 등록           GET /scores  순위 목록           GET /rank  내 기록보다 빠른 수
 *   POST /reset      임시 비밀번호 메일
 * 비밀번호는 scrypt(솔트) 해시, 세션 토큰은 무작위 UUID(180일). 모든 쿼리는 파라미터 바인딩.
 */
const crypto = require("crypto");
const express = require("express");
const db = require("../netlify/functions/_lib/db");
const { createLimiter } = require("../lib/ratelimit");
const L = require("../lib/minerush-logic");

const router = express.Router();

const SESSION_MS = 180 * 86_400_000;
const LOCK_MS = 10 * 60_000;
const RESET_COOLDOWN_MS = 10 * 60_000;

const loginRate = createLimiter({ windowMs: 60_000, max: 20 });          // IP당 분당 로그인 시도
const signupRate = createLimiter({ windowMs: 3_600_000, max: 15 });      // IP당 시간당 가입
const scoreRate = createLimiter({ windowMs: 60_000, max: 30 });
const resetRate = createLimiter({ windowMs: 600_000, max: 5 });
const pwChangeRate = createLimiter({ windowMs: 900_000, max: 10 });      // 계정당 비밀번호 변경 시도

router.use((req, res, next) => (db.isConfigured() ? next() : res.status(503).json({ ok: false, error: "db_unavailable" })));
router.use(express.json({ limit: "700kb" })); // 계정 data 는 최대 200,000자(한글이면 바이트는 더 큼)

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

async function accountByToken(token) {
  if (typeof token !== "string" || !L.UUID_RE.test(token)) return null;
  const rows = await db.query(
    "SELECT a.* FROM mr_sessions s JOIN mr_accounts a ON a.id = s.account_id WHERE s.token = ? AND s.expires_at > ? LIMIT 1",
    [token.toLowerCase(), new Date()]
  );
  return rows[0] || null;
}

async function newSession(accountId) {
  const token = crypto.randomUUID();
  await db.query("INSERT INTO mr_sessions (token, account_id, expires_at) VALUES (?, ?, ?)", [token, accountId, new Date(Date.now() + SESSION_MS)]);
  return token;
}

const parseData = (s) => { try { return JSON.parse(s); } catch { return {}; } };

/* ───── 계정 RPC ───── */
const rpc = {
  async mr_signup(a, req) {
    if (!signupRate.check(req.ip)) return fail("rate_limited");
    const username = a.p_username;
    if (typeof username !== "string" || !L.USERNAME_RE.test(username)) return fail("bad_username");
    if (!L.validPassword(a.p_password)) return fail("bad_password_format");
    const email = L.normEmail(a.p_email);
    if (email === undefined) return fail("bad_email");
    const data = a.p_data == null ? {} : a.p_data;
    if (!L.isPlainObject(data)) return fail("bad_data");
    if (L.dataTooBig(data)) return fail("too_big");
    const lower = username.toLowerCase();
    const exist = await db.query("SELECT 1 FROM mr_accounts WHERE uname_lower = ? LIMIT 1", [lower]);
    if (exist.length) return fail("taken");
    const { hash, salt } = await db.hashPassword(a.p_password);
    const id = crypto.randomUUID();
    try {
      await db.query(
        "INSERT INTO mr_accounts (id, username, uname_lower, pw_hash, pw_salt, email, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [id, username, lower, hash, salt, email, JSON.stringify(data), new Date(), new Date()]
      );
    } catch (err) {
      if (err && err.code === "ER_DUP_ENTRY") return fail("taken");
      throw err;
    }
    const token = await newSession(id);
    return { ok: true, token, username, email, data };
  },

  async mr_login(a, req) {
    if (!loginRate.check(req.ip)) return fail("rate_limited");
    const name = typeof a.p_username === "string" ? a.p_username.toLowerCase() : "";
    const rows = await db.query("SELECT * FROM mr_accounts WHERE uname_lower = ? LIMIT 1", [name]);
    const acct = rows[0];
    if (!acct) return fail("no_user");
    const now = new Date();
    let fails = acct.fails;
    if (acct.locked_until) {
      if (acct.locked_until > now) return fail("locked", { until: acct.locked_until });
      fails = 0; // 잠금 시간이 지났으면 실패 횟수를 새로 센다
    }
    const pw = typeof a.p_password === "string" ? a.p_password : "";
    if (!(await db.verifyPassword(pw, acct.pw_salt, acct.pw_hash))) {
      // locked_until 을 먼저 계산(대입은 왼쪽부터 평가되므로 fails 는 아직 옛 값)
      await db.query(
        "UPDATE mr_accounts SET locked_until = IF(? + 1 >= 10, ?, NULL), fails = ? + 1 WHERE id = ?",
        [fails, new Date(now.getTime() + LOCK_MS), fails, acct.id]
      );
      return fail("bad_password", { left: Math.max(0, 9 - fails) });
    }
    await db.query("UPDATE mr_accounts SET fails = 0, locked_until = NULL WHERE id = ?", [acct.id]);
    await db.query("DELETE FROM mr_sessions WHERE account_id = ? AND expires_at < ?", [acct.id, now]);
    const token = await newSession(acct.id);
    return { ok: true, token, username: acct.username, email: acct.email, data: parseData(acct.data) };
  },

  async mr_logout(a) {
    if (typeof a.p_token === "string" && L.UUID_RE.test(a.p_token)) await db.query("DELETE FROM mr_sessions WHERE token = ?", [a.p_token.toLowerCase()]);
    return { ok: true };
  },

  async mr_get(a) {
    const acct = await accountByToken(a.p_token);
    if (!acct) return fail("no_session");
    return { ok: true, username: acct.username, email: acct.email, data: parseData(acct.data) };
  },

  async mr_save(a) {
    const acct = await accountByToken(a.p_token);
    if (!acct) return fail("no_session");
    if (!L.isPlainObject(a.p_data) || L.dataTooBig(a.p_data)) return fail("bad_data");
    await db.query("UPDATE mr_accounts SET data = ?, updated_at = ? WHERE id = ?", [JSON.stringify(a.p_data), new Date(), acct.id]);
    return { ok: true };
  },

  async mr_set_email(a) {
    const acct = await accountByToken(a.p_token);
    if (!acct) return fail("no_session");
    const email = L.normEmail(a.p_email);
    if (email === undefined) return fail("bad_email");
    await db.query("UPDATE mr_accounts SET email = ?, updated_at = ? WHERE id = ?", [email, new Date(), acct.id]);
    return { ok: true, email };
  },

  async mr_change_password(a) {
    const acct = await accountByToken(a.p_token);
    if (!acct) return fail("no_session");
    if (!pwChangeRate.check(acct.id)) return fail("rate_limited");
    const old = typeof a.p_old === "string" ? a.p_old : "";
    if (!(await db.verifyPassword(old, acct.pw_salt, acct.pw_hash))) return fail("bad_password");
    if (!L.validPassword(a.p_new)) return fail("bad_password_format");
    const { hash, salt } = await db.hashPassword(a.p_new);
    await db.query("UPDATE mr_accounts SET pw_hash = ?, pw_salt = ?, updated_at = ? WHERE id = ?", [hash, salt, new Date(), acct.id]);
    await db.query("DELETE FROM mr_sessions WHERE account_id = ? AND token <> ?", [acct.id, a.p_token.toLowerCase()]);
    return { ok: true };
  },
};

router.post("/rpc/:fn", async (req, res) => {
  const fn = Object.prototype.hasOwnProperty.call(rpc, req.params.fn) ? rpc[req.params.fn] : null;
  if (!fn) return res.status(404).json(fail("not_found"));
  try {
    res.set("Cache-Control", "no-store");
    res.json(await fn(req.body && typeof req.body === "object" ? req.body : {}, req));
  } catch (err) {
    console.error("minerush rpc", req.params.fn, err.message);
    res.status(500).json(fail("server"));
  }
});

/* ───── 점수 ───── */
router.post("/scores", async (req, res) => {
  if (!scoreRate.check(req.ip)) return res.status(429).json(fail("rate_limited"));
  const v = L.validateScore(req.body);
  if (!v.rec) return res.status(400).json(fail(v.error));
  const r = v.rec;
  try {
    await db.query(
      "INSERT INTO mr_scores (player_id, nickname, mode, board, play_day, seed, time_ms, clicks, bv, daily_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [r.player_id, r.nickname, r.mode, r.board, r.day, r.seed, r.time_ms, r.clicks, r.bv, r.daily_key]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") return res.status(409).json(fail("already_submitted"));
    console.error("minerush score", err.message);
    res.status(500).json(fail("server"));
  }
});

router.get("/scores", async (req, res) => {
  const q = L.validateRankQuery(req.query);
  if (!q) return res.status(400).json(fail("bad_request"));
  const limit = Math.min(300, Math.max(1, parseInt(req.query.limit, 10) || (q.mode === "daily" ? 100 : 300)));
  try {
    const rows = q.mode === "daily"
      ? await db.query("SELECT nickname, time_ms, bv, player_id FROM mr_scores WHERE mode = 'daily' AND play_day = ? ORDER BY time_ms ASC, id ASC LIMIT ?", [q.day, limit])
      : await db.query("SELECT nickname, time_ms, bv, player_id FROM mr_scores WHERE mode = 'classic' AND board = ? ORDER BY time_ms ASC, id ASC LIMIT ?", [q.board, limit]);
    res.set("Cache-Control", "no-store");
    res.json(rows);
  } catch (err) {
    console.error("minerush ranks", err.message);
    res.status(500).json(fail("server"));
  }
});

router.get("/rank", async (req, res) => {
  const q = L.validateRankQuery(req.query);
  const t = Number(req.query.time_ms);
  const board = L.BOARDS.has(req.query.board) ? req.query.board : null;
  if (!q || !board || !Number.isInteger(t) || t < 1 || t > 7_200_000) return res.status(400).json(fail("bad_request"));
  try {
    const rows = q.mode === "daily"
      ? await db.query("SELECT COUNT(*) AS n FROM mr_scores WHERE mode = 'daily' AND board = ? AND play_day = ? AND time_ms < ?", [board, q.day, t])
      : await db.query("SELECT COUNT(*) AS n FROM mr_scores WHERE mode = 'classic' AND board = ? AND time_ms < ?", [board, t]);
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, n: Number(rows[0].n) });
  } catch (err) {
    console.error("minerush rank", err.message);
    res.status(500).json(fail("server"));
  }
});

/* ───── 비밀번호 찾기 (Brevo 메일) ───── */
router.post("/reset", async (req, res) => {
  const KEY = process.env.BREVO_API_KEY, FROM = process.env.MAIL_FROM;
  if (!KEY || !FROM) return res.json(fail("mail_not_configured"));
  if (!resetRate.check(req.ip)) return res.status(429).json(fail("rate_limited"));
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  if (!username || username.length > 16) return res.json(fail("no_user"));
  try {
    const rows = await db.query("SELECT * FROM mr_accounts WHERE uname_lower = ? LIMIT 1", [username.toLowerCase()]);
    const acct = rows[0];
    if (!acct) return res.json(fail("no_user"));
    if (!acct.email) return res.json(fail("no_email"));
    const now = new Date();
    if (acct.last_reset_at && acct.last_reset_at > new Date(now.getTime() - RESET_COOLDOWN_MS)) return res.json(fail("too_soon"));
    await db.query("UPDATE mr_accounts SET last_reset_at = ? WHERE id = ?", [now, acct.id]);

    const pw = L.tempPassword();
    const html = `<div style="font-family:sans-serif;font-size:15px;line-height:1.6">
      <h2>마인러시 임시 비밀번호</h2>
      <p><b>${acct.username}</b>님, 요청하신 임시 비밀번호예요.</p>
      <p style="font-size:22px;font-weight:bold;letter-spacing:2px;background:#f1f3f5;padding:10px 14px;display:inline-block;border-radius:8px">${pw}</p>
      <p>로그인한 뒤 <b>내 기록 &gt; 비밀번호 변경</b>에서 새 비밀번호로 바꿔 주세요.<br>직접 요청하지 않았다면 이 메일은 무시하셔도 돼요. 기존 비밀번호는 더 이상 쓸 수 없어요.</p></div>`;
    const m = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": KEY, "Content-Type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { email: FROM, name: "마인러시" }, to: [{ email: acct.email }], subject: "[마인러시] 임시 비밀번호 안내", htmlContent: html }),
    });
    if (!m.ok) {
      // 원인 파악용: Brevo 의 오류 설명(키·비밀번호는 포함되지 않음)만 남긴다
      const detail = await m.text().catch(() => "");
      console.error("brevo", m.status, detail.replace(/\s+/g, " ").slice(0, 300));
      return res.json(fail("mail_failed"));
    }
    // 메일이 나간 뒤에만 비밀번호를 바꾼다(메일이 실패했는데 기존 비밀번호가 사라지는 일이 없게)
    const { hash, salt } = await db.hashPassword(pw);
    await db.query("UPDATE mr_accounts SET pw_hash = ?, pw_salt = ?, fails = 0, locked_until = NULL, updated_at = ? WHERE id = ?", [hash, salt, new Date(), acct.id]);
    await db.query("DELETE FROM mr_sessions WHERE account_id = ?", [acct.id]);
    res.json({ ok: true, to: L.maskEmail(acct.email) });
  } catch (err) {
    console.error("minerush reset", err.message);
    res.status(500).json(fail("server"));
  }
});

module.exports = router;
