"use strict";
/**
 * 마인러시 서버 로직 중 DB 와 상관없는 부분(검증·날짜·메일 마스킹). routes/minerush.js 가 쓴다.
 * 규칙은 예전 Supabase 의 mr_* 함수와 scores 테이블 제약을 그대로 옮긴 것.
 */
const crypto = require("crypto");

const BOARDS = new Set(["intro", "beginner", "intermediate", "expert", "master", "hell"]);
const MODES = new Set(["daily", "classic"]);
const USERNAME_RE = /^[0-9A-Za-z가-힣_]{2,16}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DATA_CHARS = 200000;

const chars = (s) => [...s].length;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/** 한국 시간 기준 YYYY-MM-DD (daysAgo 일 전) */
function kstDay(now = Date.now(), daysAgo = 0) {
  return new Date(now + 9 * 3600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

/** 이메일: 비어 있으면 null, 형식이 틀리면 undefined, 정상이면 문자열 */
function normEmail(v) {
  const e = typeof v === "string" ? v.trim() : "";
  if (!e) return null;
  if (e.length > 255 || !EMAIL_RE.test(e)) return undefined;
  return e;
}

const validPassword = (p) => typeof p === "string" && chars(p) >= 6 && chars(p) <= 64;
const isPlainObject = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
const dataTooBig = (o) => JSON.stringify(o).length > MAX_DATA_CHARS;

/** 점수 등록 검증. 통과하면 {rec}, 아니면 {error} */
function validateScore(b, now = Date.now()) {
  if (!isPlainObject(b)) return { error: "bad_request" };
  const nickname = typeof b.nickname === "string" ? b.nickname.trim() : "";
  if (!nickname || chars(nickname) > 16) return { error: "bad_nickname" };
  if (typeof b.player_id !== "string" || !UUID_RE.test(b.player_id)) return { error: "bad_player" };
  if (!MODES.has(b.mode) || !BOARDS.has(b.board)) return { error: "bad_board" };
  if (typeof b.seed !== "string" || chars(b.seed) < 4 || chars(b.seed) > 32) return { error: "bad_seed" };
  if (!isInt(b.time_ms, 100, 7_200_000) || !isInt(b.clicks, 1, 100_000) || !isInt(b.bv, 1, 100_000)) return { error: "bad_numbers" };
  let day = null;
  if (b.mode === "daily") {
    // 데일리는 한국 기준 어제~오늘 날짜만 받는다(원본 RLS 규칙)
    if (typeof b.day !== "string" || !DAY_RE.test(b.day)) return { error: "bad_day" };
    if (b.day < kstDay(now, 1) || b.day > kstDay(now, 0)) return { error: "bad_day" };
    day = b.day;
  }
  return {
    rec: {
      player_id: b.player_id.toLowerCase(), nickname, mode: b.mode, board: b.board, day, seed: b.seed,
      time_ms: b.time_ms, clicks: b.clicks, bv: b.bv,
      daily_key: b.mode === "daily" ? `${day}|${b.player_id.toLowerCase()}` : null,
    },
  };
}

/** 순위 조회 쿼리 검증 */
function validateRankQuery(q, now = Date.now()) {
  if (!MODES.has(q.mode)) return null;
  if (q.mode === "classic" && !BOARDS.has(q.board)) return null;
  let day = null;
  if (q.mode === "daily") {
    day = typeof q.day === "string" && DAY_RE.test(q.day) ? q.day : kstDay(now);
  }
  return { mode: q.mode, board: q.mode === "classic" ? q.board : null, day };
}

const TEMP_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
function tempPassword() {
  return Array.from(crypto.randomBytes(10), (b) => TEMP_ALPHABET[b % TEMP_ALPHABET.length]).join("");
}

const maskEmail = (e) => e.replace(/^(.)(.*)(@.*)$/, (_m, a, b, c) => a + "*".repeat(Math.max(2, b.length)) + c);

module.exports = {
  BOARDS, MODES, USERNAME_RE, UUID_RE, MAX_DATA_CHARS,
  kstDay, normEmail, validPassword, isPlainObject, dataTooBig, validateScore, validateRankQuery, tempPassword, maskEmail,
};
