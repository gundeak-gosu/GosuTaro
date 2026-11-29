"use strict";
/** 실시간 허브(lib/rt-hub.js) 단위 테스트 — 시계를 주입해서 TTL/재시작 상황까지 확인 */
const assert = require("assert");
const { Hub } = require("../lib/rt-hub");

let fails = 0;
function t(name, fn) { try { fn(); console.log("PASS  " + name); } catch (e) { fails++; console.log("FAIL  " + name + "  → " + e.message); } }

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ROOM = "mr-room-K7Q2M";

t("첫 폴링: 과거 이벤트 없음, since 를 현재 seq 로", () => {
  const h = new Hub(); h.poll({ ch: ROOM, key: A, state: { nick: "a" }, send: [{ event: "emo", payload: { e: "x" } }] }, 1000);
  const r = h.poll({ ch: ROOM, key: B, state: { nick: "b" } }, 1100);
  assert.deepStrictEqual(r.events, []); assert.strictEqual(r.seq, 1); assert.ok(r.reset);
});
t("보낸 이벤트는 다른 사람만 받는다(self:false)", () => {
  const h = new Hub(); h.poll({ ch: ROOM, key: A, state: {} }, 0); const rb = h.poll({ ch: ROOM, key: B, state: {} }, 0);
  const sent = h.poll({ ch: ROOM, key: A, since: 0, send: [{ event: "start", payload: { game: { id: 1 } } }] }, 10);
  assert.deepStrictEqual(sent.events, []); // 자기 자신
  const got = h.poll({ ch: ROOM, key: B, since: rb.seq }, 20);
  assert.strictEqual(got.events.length, 1); assert.strictEqual(got.events[0].event, "start"); assert.deepStrictEqual(got.events[0].payload, { game: { id: 1 } });
  const again = h.poll({ ch: ROOM, key: B, since: got.seq }, 30); assert.deepStrictEqual(again.events, []);
});
t("이벤트 순서 유지, 여러 개 한 번에", () => {
  const h = new Hub(); h.poll({ ch: ROOM, key: B, state: {} }, 0);
  h.poll({ ch: ROOM, key: A, state: {}, send: [{ event: "act", payload: { i: 1 } }, { event: "act", payload: { i: 2 } }, { event: "prog", payload: { i: 3 } }] }, 1);
  const r = h.poll({ ch: ROOM, key: B, since: 0 }, 2);
  assert.deepStrictEqual(r.events.map((e) => e.payload.i), [1, 2, 3]);
});
t("presence: 상태 공유, 하트비트로 유지, TTL 지나면 사라짐", () => {
  const h = new Hub({ ttlMs: 12_000 });
  h.poll({ ch: ROOM, key: A, state: { nick: "a" } }, 0);
  let r = h.poll({ ch: ROOM, key: B, state: { nick: "b" } }, 1000);
  assert.deepStrictEqual(Object.keys(r.presence).sort(), [A, B]);
  h.poll({ ch: ROOM, key: B, since: 0 }, 8000); // B 하트비트
  r = h.poll({ ch: ROOM, key: B, since: 0 }, 13_000); // A 는 마지막 폴링이 13초 전
  assert.deepStrictEqual(Object.keys(r.presence), [B]);
});
t("untrack(state:null) 은 즉시 제거, 계속 듣기는 가능", () => {
  const h = new Hub(); h.poll({ ch: ROOM, key: A, state: { nick: "a" } }, 0);
  const r = h.poll({ ch: ROOM, key: A, state: null }, 10);
  assert.deepStrictEqual(r.presence, {}); assert.strictEqual(r.needState, false);
});
t("presence 에 없는 키가 상태 없이 폴링하면 needState", () => {
  const h = new Hub(); const r = h.poll({ ch: ROOM, key: A, since: 0 }, 0); assert.strictEqual(r.needState, true);
});
t("서버 재시작(since > seq)이면 reset", () => {
  const h = new Hub(); const r = h.poll({ ch: ROOM, key: A, since: 57, state: {} }, 0);
  assert.ok(r.reset); assert.strictEqual(r.seq, 0); assert.deepStrictEqual(r.events, []);
});
t("링버퍼 상한과 gap 표시", () => {
  const h = new Hub({ maxEvents: 5 });
  for (let i = 0; i < 12; i++) h.poll({ ch: ROOM, key: A, state: {}, send: [{ event: "prog", payload: { i } }] }, i);
  const r = h.poll({ ch: ROOM, key: B, since: 2, state: {} }, 20);
  assert.ok(r.gap); assert.strictEqual(r.events.length, 5); assert.strictEqual(r.events[0].payload.i, 7);
});
t("채널 분리(방/로비)", () => {
  const h = new Hub(); h.poll({ ch: "mr-lobby", key: A, state: { code: "K7Q2M" } }, 0);
  const r = h.poll({ ch: ROOM, key: B, state: {} }, 0); assert.deepStrictEqual(Object.keys(r.presence), [B]);
  const l = h.poll({ ch: "mr-lobby", key: C, since: 0 }, 0); assert.deepStrictEqual(Object.keys(l.presence), [A]);
});
t("잘못된 입력 거부", () => {
  const h = new Hub();
  const bads = [null, {}, { ch: "x", key: A }, { ch: "mr-room-abcde", key: A }, { ch: "mr-room-K7Q2M", key: "nope" }, { ch: ROOM, key: A, since: -1 }, { ch: ROOM, key: A, since: 1.5 },
    { ch: ROOM, key: A, state: [] }, { ch: ROOM, key: A, state: "x" }, { ch: ROOM, key: A, send: "x" }, { ch: ROOM, key: A, send: [{ event: "BAD!", payload: {} }] },
    { ch: ROOM, key: A, send: [{ event: "act", payload: [] }] }, { ch: ROOM, key: A, send: [{ event: "act", payload: "s" }] },
    { ch: ROOM, key: A, state: { x: "y".repeat(3000) } }, { ch: ROOM, key: A, send: [{ event: "act", payload: { x: "y".repeat(17000) } }] },
    { ch: ROOM, key: A, send: Array(31).fill({ event: "act", payload: {} }) }];
  for (const b of bads) assert.strictEqual(h.poll(b, 0).ok, false, JSON.stringify(b)?.slice(0, 70));
  assert.strictEqual(h.channels.size, 0); // 잘못된 요청은 채널을 만들지 못한다
});
t("채널/참가자 수 상한", () => {
  const h = new Hub({ maxChannels: 2, maxPresence: 2 });
  h.poll({ ch: "mr-room-AAAAA", key: A, state: {} }, 0); h.poll({ ch: "mr-room-BBBBB", key: A, state: {} }, 0);
  assert.strictEqual(h.poll({ ch: "mr-room-CCCCC", key: A, state: {} }, 0).error, "busy");
  h.poll({ ch: "mr-room-AAAAA", key: B, state: {} }, 0);
  assert.strictEqual(h.poll({ ch: "mr-room-AAAAA", key: C, state: {} }, 0).error, "full");
});
t("sweep: 비고 오래된 채널만 정리", () => {
  const h = new Hub({ ttlMs: 1000, idleMs: 5000 });
  h.poll({ ch: "mr-room-AAAAA", key: A, state: {} }, 0); h.poll({ ch: "mr-room-BBBBB", key: B, state: {} }, 4000);
  assert.strictEqual(h.sweep(5500), 1); // A: 참가자 만료 + 5.5초 무활동 → 제거, B: 활동 1.5초 전이라 유지
  assert.ok(!h.channels.has("mr-room-AAAAA")); assert.ok(h.channels.has("mr-room-BBBBB"));
});

console.log(fails === 0 ? "\n모두 통과" : `\n${fails}건 실패`);
process.exit(fails === 0 ? 0 : 1);
