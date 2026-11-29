"use strict";
/**
 * /api/ppopgi — 뽑기판 API (예전 Supabase 테이블 + RPC 를 대체).
 *   GET    /games            최근 300개 (원본과 같은 행 모양: id, created_at, doc, picks, status)
 *   GET    /version          가벼운 폴링용 변경 표식(DB 조회 없음)
 *   POST   /games            새 판 만들기 {id, createdAt, doc}
 *   DELETE /games/:id        판 삭제 (원본 정책 유지: 링크를 아는 누구나)
 *   POST   /games/:id/pick   {slot, name}
 *   POST   /games/:id/roll   {name}
 * 뽑기/던지기는 트랜잭션 + SELECT … FOR UPDATE 로 동시에 눌러도 한 칸을 두 명이 갖지 못한다.
 */
const crypto = require("crypto");
const express = require("express");
const db = require("../netlify/functions/_lib/db");
const { createLimiter } = require("../lib/ratelimit");
const logic = require("../lib/ppopgi-logic");

const router = express.Router();

const MAX_ROWS = 3000; // 오래된 판부터 정리해 DB가 무한히 커지지 않게 한다
const writeLimiter = createLimiter({ windowMs: 60_000, max: 90 });
const createRate = createLimiter({ windowMs: 60_000, max: 20 });

// 변경 표식: 이 프로세스에서 쓰기가 일어날 때마다 올라간다(서버가 다시 뜨면 bootId 가 바뀌어 클라이언트가 새로 불러온다).
const bootId = crypto.randomBytes(3).toString("hex");
let rev = 0;
const bump = () => { rev += 1; };

const bad = (res, status, error) => res.status(status).json({ ok: false, error });

function requireDb(req, res, next) {
  if (!db.isConfigured()) return bad(res, 503, "db_unavailable");
  next();
}
router.use(requireDb);
router.use(express.json({ limit: "32kb" }));

function rowOut(r) {
  const parse = (v, fb) => { try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return fb; } };
  return { id: r.id, created_at: Number(r.created_at), doc: parse(r.doc, {}), picks: parse(r.picks, {}), status: r.status };
}

router.get("/version", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, v: `${bootId}:${rev}` });
});

router.get("/games", async (req, res) => {
  try {
    const rows = await db.query("SELECT id, created_at, doc, picks, status FROM pp_games ORDER BY created_at DESC LIMIT 300");
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, v: `${bootId}:${rev}`, games: rows.map(rowOut) });
  } catch (err) {
    console.error("ppopgi list", err.message);
    bad(res, 500, "server_error");
  }
});

router.post("/games", (req, res, next) => (createRate.check(req.ip) ? next() : bad(res, 429, "rate_limited")), async (req, res) => {
  const { id, createdAt, doc } = req.body || {};
  if (typeof id !== "string" || !logic.ID_RE.test(id)) return bad(res, 400, "bad_id");
  const clean = logic.sanitizeDoc(doc);
  if (!clean) return bad(res, 400, "bad_doc");
  const now = Date.now();
  const created = Number.isFinite(createdAt) && Math.abs(createdAt - now) < 86_400_000 ? Math.trunc(createdAt) : now;
  try {
    await db.query("INSERT INTO pp_games (id, created_at, doc, picks, status) VALUES (?, ?, ?, '{}', 'open')", [id, created, JSON.stringify(clean)]);
    bump();
    res.json({ ok: true });
    // 오래된 판 정리 (실패해도 무시)
    db.query("DELETE FROM pp_games WHERE id IN (SELECT id FROM (SELECT id FROM pp_games ORDER BY created_at DESC LIMIT 18446744073709551615 OFFSET ?) t)", [MAX_ROWS]).catch(() => {});
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") return bad(res, 409, "exists");
    console.error("ppopgi create", err.message);
    bad(res, 500, "server_error");
  }
});

router.delete("/games/:id", (req, res, next) => (writeLimiter.check(req.ip) ? next() : bad(res, 429, "rate_limited")), async (req, res) => {
  if (!logic.ID_RE.test(req.params.id)) return bad(res, 400, "bad_id");
  try {
    await db.query("DELETE FROM pp_games WHERE id = ?", [req.params.id]);
    bump();
    res.json({ ok: true });
  } catch (err) {
    console.error("ppopgi delete", err.message);
    bad(res, 500, "server_error");
  }
});

/** 행 잠금 + 로직 + 저장을 한 트랜잭션으로. fn(game) 이 {ok:false,…} 를 돌려주면 저장 없이 끝낸다. */
async function withGame(id, fn) {
  const conn = await db.getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query("SELECT id, doc, picks, status FROM pp_games WHERE id = ? FOR UPDATE", [id]);
    if (!rows.length) { await conn.rollback(); return { ok: false, reason: "missing" }; }
    const r = rows[0];
    const game = { doc: JSON.parse(r.doc), picks: JSON.parse(r.picks) };
    const out = fn(game);
    if (out.ok) {
      await conn.query("UPDATE pp_games SET picks = ?, status = ? WHERE id = ?", [JSON.stringify(out.picks), out.status, id]);
    }
    await conn.commit();
    return out;
  } catch (err) {
    try { await conn.rollback(); } catch {}
    throw err;
  } finally {
    conn.release();
  }
}

function action(handler) {
  return [
    (req, res, next) => (writeLimiter.check(req.ip) ? next() : bad(res, 429, "rate_limited")),
    async (req, res) => {
      if (!logic.ID_RE.test(req.params.id)) return bad(res, 400, "bad_id");
      try {
        const out = await withGame(req.params.id, (game) => handler(game, req.body || {}));
        if (out.ok) bump();
        res.json(out);
      } catch (err) {
        console.error("ppopgi action", err.message);
        bad(res, 500, "server_error");
      }
    },
  ];
}

router.post("/games/:id/pick", ...action((game, b) => logic.pickSlot(game, b.slot, b.name)));
router.post("/games/:id/roll", ...action((game, b) => logic.rollDice(game, b.name)));

module.exports = router;
