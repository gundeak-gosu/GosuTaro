"use strict";
/**
 * 메모리 실시간 허브 — 마인러시 멀티플레이용. Supabase Realtime 의 "broadcast + presence" 만 흉내 낸다.
 * Hostinger 는 WebSocket 을 받지 못하므로 클라이언트가 짧은 주기로 POST /api/rt/poll 을 부른다.
 *   - 채널마다 이벤트 링버퍼(번호 seq, 최대 maxEvents)와 presence(키→상태, 마지막 폴링 후 ttlMs 안에 있어야 유효)
 *   - 서버가 다시 뜨면 모두 사라지지만, 클라이언트가 매 폴링마다 자기 상태를 다시 알리므로 몇 초 안에 복구된다.
 * 순수 로직(시계 주입 가능)이라 DB·HTTP 없이 테스트할 수 있다.
 */
const CHANNEL_RE = /^(mr-lobby|mr-room-[A-Z0-9]{5})$/;
const KEY_RE = /^[0-9a-fA-F-]{36}$/;
const EVENT_RE = /^[a-z_]{1,20}$/;

class Hub {
  constructor({ ttlMs = 12_000, maxEvents = 200, maxChannels = 2000, maxPresence = 200, maxEventChars = 16_384, maxStateChars = 2048, maxSendPerPoll = 30, idleMs = 60_000 } = {}) {
    Object.assign(this, { ttlMs, maxEvents, maxChannels, maxPresence, maxEventChars, maxStateChars, maxSendPerPoll, idleMs });
    this.channels = new Map(); // name -> { seq, events:[], presence:Map<key,{state,t}>, last }
  }

  /** 요청 검증 → 오류면 {error}, 정상이면 {} */
  validate(req) {
    if (!req || typeof req !== "object") return { error: "bad_request" };
    if (typeof req.ch !== "string" || !CHANNEL_RE.test(req.ch)) return { error: "bad_channel" };
    if (typeof req.key !== "string" || !KEY_RE.test(req.key)) return { error: "bad_key" };
    if (req.since != null && !(Number.isInteger(req.since) && req.since >= 0)) return { error: "bad_since" };
    if (req.state !== undefined && req.state !== null) {
      if (typeof req.state !== "object" || Array.isArray(req.state)) return { error: "bad_state" };
      if (JSON.stringify(req.state).length > this.maxStateChars) return { error: "state_too_big" };
    }
    if (req.send !== undefined) {
      if (!Array.isArray(req.send) || req.send.length > this.maxSendPerPoll) return { error: "bad_send" };
      for (const m of req.send) {
        if (!m || typeof m !== "object" || typeof m.event !== "string" || !EVENT_RE.test(m.event)) return { error: "bad_send" };
        if (m.payload !== undefined && (typeof m.payload !== "object" || m.payload === null || Array.isArray(m.payload))) return { error: "bad_send" };
        if (JSON.stringify(m.payload ?? {}).length > this.maxEventChars) return { error: "event_too_big" };
      }
    }
    return {};
  }

  poll(req, now = Date.now()) {
    const v = this.validate(req);
    if (v.error) return { ok: false, error: v.error };
    const { ch: name, key } = req;

    let ch = this.channels.get(name);
    if (!ch) {
      if (this.channels.size >= this.maxChannels) return { ok: false, error: "busy" };
      ch = { seq: 0, events: [], presence: new Map(), last: now };
      this.channels.set(name, ch);
    }
    ch.last = now;
    for (const [k, p] of ch.presence) if (now - p.t > this.ttlMs) ch.presence.delete(k);

    let needState = false;
    if (req.state === null) ch.presence.delete(key);
    else if (req.state !== undefined) {
      if (!ch.presence.has(key) && ch.presence.size >= this.maxPresence) return { ok: false, error: "full" };
      ch.presence.set(key, { state: req.state, t: now });
    } else if (ch.presence.has(key)) ch.presence.get(key).t = now; // 하트비트
    else needState = true;

    for (const m of req.send || []) {
      ch.seq += 1;
      ch.events.push({ seq: ch.seq, from: key, event: m.event, payload: m.payload ?? {} });
    }
    if (ch.events.length > this.maxEvents) ch.events.splice(0, ch.events.length - this.maxEvents);

    // 처음 들어온 클라이언트(since 없음)는 과거 이벤트를 받지 않고 지금부터 듣는다.
    let events = [];
    let reset = false, gap = false;
    if (req.since == null) reset = true;
    else if (req.since > ch.seq) reset = true; // 서버가 재시작돼 번호가 초기화됨
    else {
      const oldest = ch.events.length ? ch.events[0].seq : ch.seq + 1;
      if (req.since + 1 < oldest) gap = true; // 너무 오래 쉬어서 일부를 놓침
      events = ch.events.filter((e) => e.seq > req.since && e.from !== key).map((e) => ({ seq: e.seq, event: e.event, payload: e.payload }));
    }

    const presence = {};
    for (const [k, p] of ch.presence) presence[k] = p.state;
    return { ok: true, seq: ch.seq, events, presence, needState, reset, gap };
  }

  /** 비어 있고 오래 쓰지 않은 채널 정리 */
  sweep(now = Date.now()) {
    let removed = 0;
    for (const [name, ch] of this.channels) {
      for (const [k, p] of ch.presence) if (now - p.t > this.ttlMs) ch.presence.delete(k);
      if (ch.presence.size === 0 && now - ch.last > this.idleMs) { this.channels.delete(name); removed++; }
    }
    return removed;
  }
}

module.exports = { Hub };
