/* 고수랩 실시간 클라이언트 — 마인러시가 쓰는 "채널 · 접속자(presence) · 방송(broadcast)" 최소 API.
 * 웹소켓 대신 /api/rt/poll 로 짧은 주기 폴링한다. (서버: routes/rt.js)
 *   const c = GosuRT.createClient();
 *   const ch = c.channel('mr-room-K7Q2M', { config:{ presence:{ key: myId } } });
 *   ch.on('presence', { event:'sync' }, cb); ch.on('broadcast', { event:'start' }, msg => msg.payload);
 *   ch.subscribe(status => status === 'SUBSCRIBED'); ch.track(state); ch.send({ type:'broadcast', event, payload });
 */
(function () {
  'use strict';
  var API = '/api/rt/poll';
  var STATE_REFRESH_MS = 3000;   // 서버가 접속 표시를 잊어도(재시작 등) 몇 초 안에 복구되게 주기적으로 다시 알림
  var MAX_SEND = 30;

  function Channel(name, opts) {
    var cfg = (opts && opts.config) || {};
    this.name = name;
    this.key = (cfg.presence && cfg.presence.key) || ('00000000-0000-4000-8000-' + Math.random().toString(16).slice(2, 14).padEnd(12, '0'));
    this._interval = name === 'mr-lobby' ? 2000 : 500;
    this._presenceCbs = [];
    this._bcast = {};
    this._queue = [];
    this._since = null;
    this._state = undefined;      // undefined: 한 번도 track 안 함 · null: untrack · object: 내 상태
    this._dirty = false;
    this._needState = false;
    this._lastStateSent = 0;
    this._presence = {};
    this._presenceSig = null;
    this._waiters = [];
    this._active = false;
    this._busy = false;
    this._again = false;
    this._fails = 0;
    this._errored = false;
    this._subscribedOnce = false;
    this._timer = null;
    this._statusCb = null;
  }

  Channel.prototype.on = function (type, filter, cb) {
    if (type === 'presence') this._presenceCbs.push(cb);
    else if (type === 'broadcast' && filter && filter.event) (this._bcast[filter.event] = this._bcast[filter.event] || []).push(cb);
    return this;
  };

  Channel.prototype.subscribe = function (cb) {
    this._statusCb = cb || null;
    if (!this._active) { this._active = true; this._schedule(0); }
    return this;
  };

  Channel.prototype.send = function (msg) {
    if (msg && msg.type === 'broadcast' && msg.event) {
      this._queue.push({ event: String(msg.event), payload: msg.payload || {} });
      this._schedule(30);
    }
    return Promise.resolve('ok');
  };

  Channel.prototype.track = function (state) {
    var self = this;
    this._state = state; this._dirty = true;
    this._schedule(0);
    return new Promise(function (res) { self._waiters.push(res); });
  };

  Channel.prototype.untrack = function () {
    var self = this;
    this._state = null; this._dirty = true;
    this._schedule(0);
    return new Promise(function (res) { self._waiters.push(res); });
  };

  Channel.prototype.presenceState = function () {
    var out = {}, p = this._presence;
    for (var k in p) out[k] = [p[k]];
    return out;
  };

  Channel.prototype.unsubscribe = function () {
    if (this._active && this._state && typeof this._state === 'object') this._leaveBeacon();
    this._active = false; clearTimeout(this._timer);
    this._flushWaiters();
    return Promise.resolve('ok');
  };

  Channel.prototype._leaveBeacon = function () {
    try { navigator.sendBeacon(API, new Blob([JSON.stringify({ ch: this.name, key: this.key, state: null })], { type: 'application/json' })); } catch (e) {}
  };

  Channel.prototype._flushWaiters = function () { var w = this._waiters; this._waiters = []; w.forEach(function (r) { r('ok'); }); };

  Channel.prototype._schedule = function (ms) {
    var self = this;
    if (!this._active) return;
    if (this._busy) { this._again = true; return; }
    clearTimeout(this._timer);
    this._timer = setTimeout(function () { self._tick(); }, ms);
  };

  Channel.prototype._notify = function (status) { if (this._statusCb) { try { this._statusCb(status); } catch (e) {} } };

  Channel.prototype._tick = function () {
    var self = this;
    if (!this._active) return;
    if (this._busy) { this._again = true; return; }
    this._busy = true; this._again = false;

    var now = Date.now(), body = { ch: this.name, key: this.key };
    if (this._since != null) body.since = this._since;
    var sent = this._queue.splice(0, MAX_SEND);
    if (sent.length) body.send = sent;
    var sendState = false;
    if (this._state !== undefined) {
      if (this._dirty || this._needState) sendState = true;
      else if (this._state && now - this._lastStateSent > STATE_REFRESH_MS) sendState = true;
    }
    if (sendState) body.state = this._state;
    var waiters = sendState ? this._waiters.splice(0) : [];

    fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok && j && j.ok, status: r.status, j: j }; }); })
      .then(function (res) {
        if (!self._active) { waiters.forEach(function (w) { w('ok'); }); return; }
        if (!res.ok) throw new Error('rt ' + res.status);
        var j = res.j;
        self._fails = 0; self._since = j.seq;
        if (sendState) { self._dirty = false; self._needState = false; self._lastStateSent = Date.now(); }
        if (j.needState && self._state && typeof self._state === 'object') { self._needState = true; self._again = true; }
        if (!self._subscribedOnce || self._errored) { self._subscribedOnce = true; self._errored = false; self._notify('SUBSCRIBED'); }
        // 접속자 변화 → 'sync'
        var sig = JSON.stringify(Object.keys(j.presence).sort().map(function (k) { return [k, j.presence[k]]; }));
        self._presence = j.presence || {};
        if (sig !== self._presenceSig) { self._presenceSig = sig; self._presenceCbs.forEach(function (cb) { try { cb(); } catch (e) {} }); }
        // 방송 이벤트
        (j.events || []).forEach(function (e) {
          (self._bcast[e.event] || []).forEach(function (cb) { try { cb({ type: 'broadcast', event: e.event, payload: e.payload }); } catch (err) {} });
        });
        waiters.forEach(function (w) { w('ok'); });
      })
      .catch(function (err) {
        // 실패하면 보내려던 이벤트를 앞으로 되돌려 다음 폴링에 다시 보낸다
        self._queue = sent.concat(self._queue);
        if (sendState) self._waiters = waiters.concat(self._waiters);
        self._fails++;
        if (self._fails >= 5 && !self._errored) { self._errored = true; self._notify('CHANNEL_ERROR'); }
      })
      .then(function () {
        self._busy = false;
        if (!self._active) return;
        var wait = self._fails ? Math.min(5000, 500 * (self._fails + 1)) : (self._again || self._queue.length ? 30 : self._interval);
        self._schedule(wait);
      });
  };

  function createClient() {
    var set = [];
    return {
      channel: function (name, opts) { var c = new Channel(name, opts); set.push(c); return c; },
      removeChannel: function (ch) { set = set.filter(function (c) { return c !== ch; }); return ch.unsubscribe(); },
      _all: function () { return set; }
    };
  }

  var clients = [];
  window.GosuRT = { createClient: function () { var c = createClient(); clients.push(c); return c; } };

  // 탭을 닫거나 떠날 때 접속 표시를 바로 지운다 (안 해도 12초 뒤 자동으로 사라짐)
  window.addEventListener('pagehide', function () {
    clients.forEach(function (c) { c._all().forEach(function (ch) { if (ch._active && ch._state && typeof ch._state === 'object') ch._leaveBeacon(); }); });
  });
})();
