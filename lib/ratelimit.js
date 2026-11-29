"use strict";
/**
 * 아주 가벼운 메모리 레이트리밋 (고정 윈도우).
 * 단일 Node 프로세스 기준이며, 서버가 재시작되면 초기화된다.
 *   const limiter = createLimiter({ windowMs: 60_000, max: 20 });
 *   app.post("/api/x", limiter.middleware, handler)      // IP 기준
 *   if (!limiter.check("login:" + username)) ...          // 임의 키 기준
 */
function createLimiter({ windowMs, max, maxKeys = 20_000 }) {
  const hits = new Map(); // key -> { count, resetAt }
  let lastSweep = Date.now();

  function check(key) {
    const now = Date.now();
    if (now - lastSweep > windowMs) {
      for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
      lastSweep = now;
    }
    if (hits.size > maxKeys) hits.clear(); // 메모리 폭주 방지
    let h = hits.get(key);
    if (!h || h.resetAt < now) {
      h = { count: 0, resetAt: now + windowMs };
      hits.set(key, h);
    }
    h.count += 1;
    return h.count <= max;
  }

  function middleware(req, res, next) {
    if (check(req.ip || "unknown")) return next();
    res.status(429).json({ ok: false, error: "rate_limited" });
  }

  return { check, middleware };
}

module.exports = { createLimiter };
