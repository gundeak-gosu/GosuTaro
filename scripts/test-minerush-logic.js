"use strict";
/** 마인러시 서버 검증 로직 단위 테스트 (DB 없음). */
const assert = require("assert");
const L = require("../lib/minerush-logic");

let fails = 0;
function t(name, fn) { try { fn(); console.log("PASS  " + name); } catch (e) { fails++; console.log("FAIL  " + name + "  → " + e.message); } }

const PID = "123e4567-e89b-42d3-a456-426614174000";
const NOW = Date.parse("2026-11-29T20:00:00Z"); // 한국 시간으로는 11/30 05:00
const base = (o = {}) => ({ player_id: PID, nickname: "철수", mode: "classic", board: "expert", seed: "abcd", time_ms: 12345, clicks: 40, bv: 60, ...o });

t("kstDay: UTC 20시는 한국 다음 날", () => {
  assert.strictEqual(L.kstDay(NOW), "2026-11-30"); assert.strictEqual(L.kstDay(NOW, 1), "2026-11-29");
  assert.strictEqual(L.kstDay(Date.parse("2026-11-29T14:59:59Z")), "2026-11-29");
  assert.strictEqual(L.kstDay(Date.parse("2026-11-29T15:00:00Z")), "2026-11-30");
});
t("아이디 규칙", () => {
  for (const ok of ["ab", "철수", "a_1", "가나다라마바사아자차카타파하가나"]) assert.ok(L.USERNAME_RE.test(ok), ok);
  for (const bad of ["a", "a b", "a-b", "a".repeat(17), "<b>", "a@b", ""]) assert.ok(!L.USERNAME_RE.test(bad), bad);
});
t("비밀번호 길이 6~64", () => {
  assert.ok(L.validPassword("123456")); assert.ok(L.validPassword("x".repeat(64)));
  assert.ok(!L.validPassword("12345")); assert.ok(!L.validPassword("x".repeat(65))); assert.ok(!L.validPassword(null)); assert.ok(!L.validPassword(123456));
});
t("이메일 정규화", () => {
  assert.strictEqual(L.normEmail(""), null); assert.strictEqual(L.normEmail("   "), null); assert.strictEqual(L.normEmail(null), null);
  assert.strictEqual(L.normEmail(" a@b.co "), "a@b.co"); assert.strictEqual(L.normEmail("a@b"), undefined); assert.strictEqual(L.normEmail("a b@c.de"), undefined);
});
t("점수: 정상 classic / daily", () => {
  const c = L.validateScore(base(), NOW); assert.ok(c.rec); assert.strictEqual(c.rec.day, null); assert.strictEqual(c.rec.daily_key, null);
  const d = L.validateScore(base({ mode: "daily", day: "2026-11-30" }), NOW);
  assert.strictEqual(d.rec.daily_key, `2026-11-30|${PID}`);
});
t("점수: 데일리는 한국 기준 어제~오늘만", () => {
  assert.ok(L.validateScore(base({ mode: "daily", day: "2026-11-29" }), NOW).rec);
  for (const day of ["2026-11-28", "2026-12-01", "x", null, undefined, "2026-11-30 "]) assert.ok(L.validateScore(base({ mode: "daily", day }), NOW).error, String(day));
});
t("점수: 범위 밖/잘못된 값 거부", () => {
  const bads = [{ time_ms: 99 }, { time_ms: 7_200_001 }, { time_ms: 1.5 }, { time_ms: "100" }, { clicks: 0 }, { bv: 100001 }, { board: "x" }, { mode: "x" },
    { seed: "abc" }, { seed: "a".repeat(33) }, { nickname: "" }, { nickname: "   " }, { nickname: "a".repeat(17) }, { player_id: "nope" }, { player_id: 5 }];
  for (const b of bads) assert.ok(L.validateScore(base(b), NOW).error, JSON.stringify(b));
  for (const x of [null, [], "s", 1]) assert.ok(L.validateScore(x, NOW).error);
});
t("점수: 닉네임 trim, player_id 소문자화", () => {
  const r = L.validateScore(base({ nickname: "  영희 ", player_id: PID.toUpperCase() }), NOW).rec;
  assert.strictEqual(r.nickname, "영희"); assert.strictEqual(r.player_id, PID);
});
t("순위 쿼리 검증", () => {
  assert.deepStrictEqual(L.validateRankQuery({ mode: "daily" }, NOW), { mode: "daily", board: null, day: "2026-11-30" });
  assert.deepStrictEqual(L.validateRankQuery({ mode: "classic", board: "hell" }, NOW), { mode: "classic", board: "hell", day: null });
  assert.strictEqual(L.validateRankQuery({ mode: "classic", board: "x" }, NOW), null); assert.strictEqual(L.validateRankQuery({ mode: "z" }, NOW), null);
});
t("임시 비밀번호/메일 마스킹", () => {
  for (let i = 0; i < 50; i++) assert.ok(/^[abcdefghjkmnpqrstuvwxyz23456789]{10}$/.test(L.tempPassword()));
  assert.strictEqual(L.maskEmail("hong@example.com"), "h***@example.com"); assert.strictEqual(L.maskEmail("ab@x.co"), "a**@x.co");
});
t("data 크기 제한", () => {
  assert.ok(!L.dataTooBig({ a: "x".repeat(1000) })); assert.ok(L.dataTooBig({ a: "x".repeat(200001) }));
  assert.ok(L.isPlainObject({})); assert.ok(!L.isPlainObject([])); assert.ok(!L.isPlainObject(null));
});

console.log(fails === 0 ? "\n모두 통과" : `\n${fails}건 실패`);
process.exit(fails === 0 ? 0 : 1);
