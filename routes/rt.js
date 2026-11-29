"use strict";
/**
 * /api/rt/poll — 마인러시 멀티플레이 실시간(HTTP 폴링). 로직은 lib/rt-hub.js.
 * DB 를 쓰지 않는 가벼운 요청이라 전역 레이트리밋과 별도의(더 넉넉한) 한도를 쓴다:
 * 한 사무실/학교 와이파이에서 여러 명이 같은 IP로 접속해도 막히지 않도록 IP당 분당 6000회.
 */
const express = require("express");
const { Hub } = require("../lib/rt-hub");
const { createLimiter } = require("../lib/ratelimit");

const router = express.Router();
const hub = new Hub();
const ipLimiter = createLimiter({ windowMs: 60_000, max: 6000 });
const sendLimiter = createLimiter({ windowMs: 10_000, max: 400, maxKeys: 50_000 }); // 사용자(key)당 10초에 이벤트 400개

setInterval(() => hub.sweep(), 30_000).unref();

router.use(express.json({ limit: "96kb" }));

router.post("/poll", (req, res) => {
  if (!ipLimiter.check(req.ip)) return res.status(429).json({ ok: false, error: "rate_limited" });
  const b = req.body;
  const n = b && Array.isArray(b.send) ? b.send.length : 0;
  if (n && typeof b.key === "string") for (let i = 0; i < n; i++) if (!sendLimiter.check(b.key)) return res.status(429).json({ ok: false, error: "rate_limited" });
  const out = hub.poll(b);
  res.set("Cache-Control", "no-store");
  res.status(out.ok ? 200 : 400).json(out);
});

module.exports = router;
module.exports.hub = hub;
