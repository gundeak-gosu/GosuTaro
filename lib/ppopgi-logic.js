"use strict";
/**
 * 뽑기판 서버 로직(순수 함수, DB 없음) — 예전 Supabase Postgres 함수(pick_slot / roll_dice / _dice_pending)와
 * 테이블 제약(check)을 JS로 옮긴 것. routes/ppopgi.js 가 트랜잭션 안에서 호출한다.
 */
const crypto = require("crypto");

const STYLES = new Set(["card", "ladder", "scratch", "dice"]);
const MODES = new Set(["prize", "rank", "custom"]);
const TIERS = new Set(["win", "lose", "rank", "item"]);
const ID_RE = /^[a-z0-9]{4,24}$/;
const MAX_N = 40;
const MAX_DOC_CHARS = 20000; // 원본 check (length(doc::text) < 20000)

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const chars = (s) => [...s].length;
const str = (v, max) => (typeof v === "string" && chars(v) <= max ? v : null);

/** 클라이언트가 보낸 doc 을 검사하고, 허용한 필드만 복사한 깨끗한 doc 을 돌려준다. 문제가 있으면 null. */
function sanitizeDoc(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  const title = str(d.title ?? "", 40);
  const winLabel = str(d.winLabel ?? "당첨", 20);
  const loseLabel = str(d.loseLabel ?? "꽝", 20);
  if (title === null || winLabel === null || loseLabel === null) return null;
  if (!MODES.has(d.mode) || !STYLES.has(d.style) || !STYLES.has(d.styleChoice)) return null;
  if (!isInt(d.n, 2, MAX_N) || !isInt(d.wins ?? 0, 0, MAX_N) || !isInt(d.rows ?? 0, 0, 40)) return null;

  const items = [];
  if (!Array.isArray(d.items ?? []) || (d.items ?? []).length > MAX_N) return null;
  for (const it of d.items ?? []) {
    if (!it || typeof it !== "object") return null;
    const label = str(it.label, 60);
    if (label === null || !isInt(it.k, 1, MAX_N)) return null;
    items.push({ label, k: it.k });
  }

  const names = [];
  if (!Array.isArray(d.names ?? []) || (d.names ?? []).length > MAX_N) return null;
  for (const nm of d.names ?? []) {
    const s = str(nm, 20);
    if (s === null) return null;
    names.push(s);
  }

  const posRes = [];
  if (!Array.isArray(d.posRes ?? []) || (d.posRes ?? []).length > MAX_N) return null;
  for (const r of d.posRes ?? []) {
    if (!r || typeof r !== "object" || !TIERS.has(r.t)) return null;
    const label = str(r.label, 60);
    if (label === null) return null;
    const out = { t: r.t, label };
    if (r.k !== undefined) {
      if (!isInt(r.k, 0, 1000)) return null;
      out.k = r.k;
    }
    posRes.push(out);
  }

  const posKeys = [];
  if (!Array.isArray(d.posKeys ?? []) || (d.posKeys ?? []).length > MAX_N) return null;
  for (const k of d.posKeys ?? []) {
    const s = str(k, 12);
    if (s === null) return null;
    posKeys.push(s);
  }

  const rungs = [];
  if (!Array.isArray(d.rungs ?? []) || (d.rungs ?? []).length > 1000) return null;
  for (const r of d.rungs ?? []) {
    if (typeof r !== "string" || !/^\d{1,3}-\d{1,3}$/.test(r)) return null;
    rungs.push(r);
  }

  const enc = d.enc ?? "";
  if (typeof enc !== "string" || enc.length > 8000 || !/^[A-Za-z0-9+/=]*$/.test(enc)) return null;

  const doc = {
    title, mode: d.mode, n: d.n, wins: d.wins ?? 0, winLabel, loseLabel,
    items, names, styleChoice: d.styleChoice, style: d.style,
    enc, posRes, posKeys, rows: d.rows ?? 0, rungs,
  };
  if (JSON.stringify(doc).length >= MAX_DOC_CHARS) return null;
  return doc;
}

const cleanName = (v) => (typeof v === "string" ? v.trim() : "");
const validName = (nm) => nm !== "" && chars(nm) <= 20;

/**
 * 동점 처리: 아직 (depth+1)번째 주사위를 던져야 하는 사람들의 이름 목록.
 * players: [{name, r:[[a,b],...]}]  keys: 자리별 결과 키(같은 키끼리는 순위가 갈려도 상관없음)
 */
function dicePending(players, keys, depth, startpos) {
  const need = players.filter((p) => (p.r || []).length <= depth).map((p) => p.name);
  if (need.length > 0) return need;

  const groups = new Map(); // 합계 -> 멤버
  for (const p of players) {
    const tot = Number(p.r[depth][0]) + Number(p.r[depth][1]);
    if (!groups.has(tot)) groups.set(tot, []);
    groups.get(tot).push(p);
  }
  const result = [];
  let pos = startpos;
  for (const [, mem] of [...groups.entries()].sort((a, b) => b[0] - a[0])) {
    const c = mem.length;
    if (c > 1) {
      const distinct = new Set(keys.slice(pos, pos + c).filter((k) => k !== undefined && k !== null));
      if (distinct.size > 1) result.push(...dicePending(mem, keys, depth + 1, pos));
    }
    pos += c;
  }
  return result;
}

const playersOf = (picks) => Object.values(picks);
const rollOnce = () => [crypto.randomInt(1, 7), crypto.randomInt(1, 7)];

/** 카드/긁기/사다리에서 한 칸 뽑기. 원본 pick_slot. */
function pickSlot(game, slot, rawName, now = Date.now()) {
  const { doc, picks } = game;
  if (doc.style === "dice") return { ok: false, reason: "bad" };
  const nm = cleanName(rawName);
  if (!validName(nm) || !Number.isInteger(slot) || slot < 0 || slot >= doc.n) return { ok: false, reason: "bad" };
  const k = "s" + slot;
  if (Object.prototype.hasOwnProperty.call(picks, k)) return { ok: false, reason: "taken", picks };
  if (Object.values(picks).some((v) => v.name === nm)) return { ok: false, reason: "dup", picks };
  const next = { ...picks, [k]: { name: nm, at: now } };
  const status = Object.keys(next).length >= doc.n ? "done" : "open";
  return { ok: true, picks: next, status };
}

/** 주사위 던지기. 원본 roll_dice. dice 를 넘기면 그 값을 쓴다(테스트용). */
function rollDice(game, rawName, dice = rollOnce(), now = Date.now()) {
  const { doc, picks } = game;
  if (doc.style !== "dice") return { ok: false, reason: "bad" };
  const n = doc.n;
  const nm = cleanName(rawName);
  if (!validName(nm)) return { ok: false, reason: "bad" };
  const keys = doc.posKeys || [];
  let next = { ...picks };
  let cnt = Object.keys(next).length;
  let k = Object.keys(next).find((key) => next[key].name === nm);

  if (k === undefined) {
    if (cnt >= n) return { ok: false, reason: "full", picks };
    for (let i = 0; i < n; i++) if (!Object.prototype.hasOwnProperty.call(next, "s" + i)) { k = "s" + i; break; }
    next[k] = { name: nm, at: now, r: [dice] };
    cnt += 1;
  } else {
    if (cnt < n) return { ok: false, reason: "wait", picks };
    const need = dicePending(playersOf(next), keys, 0, 0);
    if (!need.includes(nm)) return { ok: false, reason: "nope", picks };
    next[k] = { ...next[k], r: [...(next[k].r || []), dice], at: now };
  }

  let status = "open";
  if (cnt >= n) status = dicePending(playersOf(next), keys, 0, 0).length === 0 ? "done" : "open";
  return { ok: true, dice, picks: next, status };
}

module.exports = { sanitizeDoc, dicePending, pickSlot, rollDice, ID_RE, MAX_N };
