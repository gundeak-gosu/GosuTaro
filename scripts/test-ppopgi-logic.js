"use strict";
/** 뽑기판 서버 로직 단위 테스트 (DB 없음). npm run test:logic */
const assert = require("assert");
const L = require("../lib/ppopgi-logic");

let fails = 0;
function t(name, fn) {
  try { fn(); console.log("PASS  " + name); } catch (e) { fails++; console.log("FAIL  " + name + "  → " + e.message); }
}

const cardDoc = (n = 3) => ({ style: "card", n });
const diceDoc = (n, keys) => ({ style: "dice", n, posKeys: keys });

/* ───── pick_slot ───── */
t("pick: 정상 뽑기", () => {
  const r = L.pickSlot({ doc: cardDoc(3), picks: {} }, 1, " 민수 ", 1000);
  assert.deepStrictEqual(r, { ok: true, picks: { s1: { name: "민수", at: 1000 } }, status: "open" });
});
t("pick: 마지막 칸이면 done", () => {
  const picks = { s0: { name: "a", at: 1 }, s1: { name: "b", at: 2 } };
  assert.strictEqual(L.pickSlot({ doc: cardDoc(3), picks }, 2, "c").status, "done");
});
t("pick: 이미 뽑힌 칸 → taken", () => {
  const picks = { s1: { name: "a", at: 1 } };
  const r = L.pickSlot({ doc: cardDoc(3), picks }, 1, "b");
  assert.strictEqual(r.reason, "taken"); assert.deepStrictEqual(r.picks, picks);
});
t("pick: 같은 이름 중복 → dup", () => {
  assert.strictEqual(L.pickSlot({ doc: cardDoc(3), picks: { s0: { name: "a", at: 1 } } }, 1, "a").reason, "dup");
});
t("pick: 잘못된 입력 → bad", () => {
  const g = { doc: cardDoc(3), picks: {} };
  for (const [s, n] of [[-1, "a"], [3, "a"], [1.5, "a"], ["1", "a"], [0, ""], [0, "   "], [0, "x".repeat(21)], [0, 5], [0, null]])
    assert.strictEqual(L.pickSlot(g, s, n).reason, "bad", JSON.stringify([s, n]));
});
t("pick: 주사위 판에는 pick 불가", () => {
  assert.strictEqual(L.pickSlot({ doc: diceDoc(2, ["w", "l"]), picks: {} }, 0, "a").reason, "bad");
});
t("pick: 20자 이름(한글 포함)은 허용", () => {
  assert.strictEqual(L.pickSlot({ doc: cardDoc(3), picks: {} }, 0, "가".repeat(20)).ok, true);
});

/* ───── dicePending / roll_dice ───── */
const P = (name, ...rolls) => ({ name, r: rolls });

t("pending: 아직 안 던진 사람", () => {
  assert.deepStrictEqual(L.dicePending([P("a", [3, 4]), { name: "b", r: [] }], ["x", "y"], 0, 0), ["b"]);
});
t("pending: 합이 다 다르면 없음", () => {
  assert.deepStrictEqual(L.dicePending([P("a", [6, 6]), P("b", [3, 4]), P("c", [1, 2])], ["1", "2", "3"], 0, 0), []);
});
t("pending: 동점이어도 같은 결과 키면 재대결 불필요", () => {
  // 1,2등 자리가 같은 'l' 키(둘 다 꽝)면 굳이 가를 필요 없다
  assert.deepStrictEqual(L.dicePending([P("a", [3, 4]), P("b", [2, 5]), P("c", [1, 1])], ["w", "w", "l"], 0, 0), []);
});
t("pending: 동점 + 다른 결과 키 → 동점자만", () => {
  const need = L.dicePending([P("a", [3, 4]), P("b", [2, 5]), P("c", [1, 1])], ["w", "l", "l"], 0, 0);
  assert.deepStrictEqual(need.sort(), ["a", "b"]);
});
t("pending: 재대결에서 또 동점이면 한 단계 더", () => {
  const players = [P("a", [3, 4], [2, 2]), P("b", [2, 5], [1, 3]), P("c", [1, 1])];
  assert.deepStrictEqual(L.dicePending(players, ["w", "l", "l"], 0, 0).sort(), ["a", "b"]);
  const settled = [P("a", [3, 4], [6, 2]), P("b", [2, 5], [1, 3]), P("c", [1, 1])];
  assert.deepStrictEqual(L.dicePending(settled, ["w", "l", "l"], 0, 0), []);
});
t("pending: 재대결 한 명만 던졌으면 그 사람이 아닌 상대가 pending", () => {
  const players = [P("a", [3, 4], [2, 2]), P("b", [2, 5]), P("c", [1, 1])];
  assert.deepStrictEqual(L.dicePending(players, ["w", "l", "l"], 0, 0), ["b"]);
});

t("roll: 새 참가자가 첫 빈 자리에 들어감", () => {
  const r = L.rollDice({ doc: diceDoc(3, ["w", "l", "l"]), picks: { s0: P("a", [1, 1]) } }, "b", [2, 3], 5);
  assert.strictEqual(r.ok, true); assert.deepStrictEqual(Object.keys(r.picks), ["s0", "s1"]);
  assert.deepStrictEqual(r.picks.s1, { name: "b", at: 5, r: [[2, 3]] }); assert.strictEqual(r.status, "open");
});
t("roll: 같은 사람이 인원 다 차기 전에 또 던지면 wait", () => {
  assert.strictEqual(L.rollDice({ doc: diceDoc(3, ["w", "l", "l"]), picks: { s0: P("a", [1, 1]) } }, "a").reason, "wait");
});
t("roll: 정원 초과 → full", () => {
  const picks = { s0: P("a", [1, 1]), s1: P("b", [2, 2]) };
  assert.strictEqual(L.rollDice({ doc: diceDoc(2, ["w", "l"]), picks }, "c").reason, "full");
});
t("roll: 마지막 사람이 던져 동점 없으면 done", () => {
  const picks = { s0: P("a", [6, 6]), s1: P("b", [1, 2]) };
  const r = L.rollDice({ doc: diceDoc(3, ["w", "m", "l"]), picks }, "c", [3, 3]);
  assert.strictEqual(r.status, "done");
});
t("roll: 마지막 사람이 던져 동점이면 open, 동점자만 재던질 수 있음", () => {
  const doc = diceDoc(3, ["w", "l", "l"]);
  let r = L.rollDice({ doc, picks: { s0: P("a", [3, 4]), s1: P("b", [2, 5]) } }, "c", [1, 1]);
  assert.strictEqual(r.status, "open");
  const game = { doc, picks: r.picks };
  assert.strictEqual(L.rollDice(game, "c").reason, "nope"); // 동점 아님
  r = L.rollDice(game, "a", [6, 6]);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.status, "open"); // b 가 아직
  r = L.rollDice({ doc, picks: r.picks }, "b", [1, 1]);
  assert.strictEqual(r.status, "done"); // a 12 > b 7 → 가려짐
});
t("roll: 일반 판에서는 roll 불가 / 이름 검증", () => {
  assert.strictEqual(L.rollDice({ doc: cardDoc(3), picks: {} }, "a").reason, "bad");
  assert.strictEqual(L.rollDice({ doc: diceDoc(2, ["w", "l"]), picks: {} }, "  ").reason, "bad");
});
t("roll: 실제 난수는 1~6", () => {
  for (let i = 0; i < 300; i++) {
    const r = L.rollDice({ doc: diceDoc(2, ["w", "l"]), picks: {} }, "a");
    assert.ok(r.dice.every((d) => d >= 1 && d <= 6 && Number.isInteger(d)));
  }
});

/* ───── doc 검증 ───── */
const goodDoc = () => ({
  title: "점심", mode: "prize", n: 3, wins: 1, winLabel: "당첨", loseLabel: "꽝", items: [], names: [],
  styleChoice: "card", style: "card", enc: "AbC1+/=", posRes: [], posKeys: [], rows: 0, rungs: [],
});
t("doc: 정상 통과 + 알 수 없는 필드 제거", () => {
  const d = L.sanitizeDoc({ ...goodDoc(), evil: "<script>", picks: { s0: 1 } });
  assert.ok(d && !("evil" in d) && !("picks" in d));
});
t("doc: 잘못된 값들은 거부", () => {
  const bads = [
    { n: 1 }, { n: 41 }, { n: "3" }, { mode: "x" }, { style: "boom" }, { styleChoice: "z" }, { title: "x".repeat(41) },
    { enc: "<img src=x>" }, { enc: "a".repeat(9000) }, { rungs: ["a-b"] }, { rungs: ["1-2", 5] },
    { items: [{ label: "a", k: 0 }] }, { items: [{ label: "a", k: 1 }, ...Array(40).fill({ label: "a", k: 1 })] },
    { names: ["x".repeat(21)] }, { posRes: [{ t: "evil", label: "a" }] }, { posKeys: ["x".repeat(13)] },
    { wins: -1 }, { rows: 99 },
  ];
  for (const b of bads) assert.strictEqual(L.sanitizeDoc({ ...goodDoc(), ...b }), null, JSON.stringify(b).slice(0, 60));
  assert.strictEqual(L.sanitizeDoc(null), null); assert.strictEqual(L.sanitizeDoc([]), null); assert.strictEqual(L.sanitizeDoc("x"), null);
});
t("doc: 사다리/주사위 판 정상", () => {
  assert.ok(L.sanitizeDoc({ ...goodDoc(), style: "ladder", styleChoice: "ladder", rows: 9, rungs: ["0-0", "3-1"] }));
  assert.ok(L.sanitizeDoc({ ...goodDoc(), style: "dice", styleChoice: "dice", enc: "", posRes: [{ t: "win", label: "당첨" }, { t: "rank", k: 2, label: "2등" }], posKeys: ["w", "r2"] }));
});
t("id 정규식", () => {
  assert.ok(L.ID_RE.test("abc123")); assert.ok(!L.ID_RE.test("ab")); assert.ok(!L.ID_RE.test("AB12CD")); assert.ok(!L.ID_RE.test("a-b-c-d"));
});

console.log(fails === 0 ? "\n모두 통과" : `\n${fails}건 실패`);
process.exit(fails === 0 ? 0 : 1);
