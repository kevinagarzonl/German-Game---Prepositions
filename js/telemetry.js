// Asks for nothing by itself: it stores and sends game events only after setConsent(true).
// Events wait in the browser and leave in batches, so the game never waits for the network.
(function (root) {
  const KEYS = {
    consent: 'praepo-trio-consent', player: 'praepo-trio-player', source: 'praepo-trio-source',
    outbox: 'praepo-trio-outbox', visit: 'praepo-trio-visit',
  };
  const MAX_WAITING = 2000;
  const BATCH = 100;
  const SEND_EVERY = 10;
  const VISIT_GAP = 30 * 60 * 1000;
  const KEEPALIVE_LIMIT = 60000; // browsers refuse larger requests while a page closes
  const COLUMNS = ['session_id', 'topic', 'level', 'deck', 'lang', 'verb_key'];
  const LOG_TYPES = ['session_start', 'answer', 'session_end'];

  // Short names used by the game's own log → names used by the database.
  function fromLog({ t, ev, sid, tp, lv, dk, lang, k, ...rest }) {
    return { session_id: sid ?? null, topic: tp ?? null, level: lv ?? null, deck: dk ?? null, lang: lang ?? null, verb_key: k ?? null, ...rest };
  }

  function create({ storage, fetch, now, uuid, baseUrl, headers = {}, source, version }) {
    let sending = null;
    let next = null;
    let forgetting = false;
    let sinceFlush = 0;

    const usable = (() => {
      try {
        storage.setItem('praepo-trio-test', '1');
        storage.removeItem('praepo-trio-test');
        return true;
      } catch { return false; }
    })();

    const read = (key) => { try { return storage.getItem(key); } catch { return null; } };
    const write = (key, value) => { try { storage.setItem(key, value); } catch { /* full storage: lose the event, not the game */ } };
    const drop = (key) => { try { storage.removeItem(key); } catch { /* same */ } };
    const readJson = (key, fallback) => { try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; } };

    const consent = () => { const v = read(KEYS.consent); return v === 'yes' || v === 'no' ? v : null; };
    const measuring = () => usable && consent() === 'yes';
    const waiting = () => { const v = readJson(KEYS.outbox, []); return Array.isArray(v) ? v : []; };
    const enqueue = (events) => write(KEYS.outbox, JSON.stringify([...waiting(), ...events].slice(-MAX_WAITING)));

    function post(path, body) {
      const text = JSON.stringify(body);
      return fetch(baseUrl + path, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: text, keepalive: text.length < KEEPALIVE_LIMIT,
      });
    }

    function buildEvent(type, fields, ts, visitId, imported) {
      const e = { event_id: uuid(), visit_id: visitId, type, client_ts: new Date(ts).toISOString(), game_version: version, imported, detail: {} };
      for (const c of COLUMNS) e[c] = fields[c] ?? null;
      for (const [k, v] of Object.entries(fields)) if (!COLUMNS.includes(k)) e.detail[k] = v;
      return e;
    }

    // A visit ends after 30 minutes without activity, even if the tab stays open.
    function currentVisit() {
      const v = readJson(KEYS.visit, null);
      const active = v && now() - v.at <= VISIT_GAP;
      const id = active ? v.id : uuid();
      write(KEYS.visit, JSON.stringify({ id, at: now() }));
      if (!active) enqueue([buildEvent('visit', {}, now(), id, false)]);
      return id;
    }

    function track(type, fields = {}) {
      if (!measuring()) return;
      const visitId = currentVisit();
      enqueue([buildEvent(type, fields, now(), visitId, false)]);
      sinceFlush++;
      if (sinceFlush >= SEND_EVERY || type === 'session_end') flush();
    }

    async function sendAll() {
      while (measuring()) {
        const batch = waiting().slice(0, BATCH);
        if (!batch.length) return;
        let res;
        try {
          res = await post('/events', { player_id: read(KEYS.player), source: read(KEYS.source), events: batch });
        } catch { return; }
        // 400 and 413 will never succeed. Anything else is worth another try later.
        if (!res.ok && res.status !== 400 && res.status !== 413) return;
        const done = new Set(batch.map((e) => e.event_id));
        write(KEYS.outbox, JSON.stringify(waiting().filter((e) => !done.has(e.event_id))));
      }
    }

    function flush() {
      if (forgetting || !measuring()) return Promise.resolve();
      sinceFlush = 0;
      if (sending) {
        // The current send may have finished reading the list: go once more after it.
        next ??= sending.then(() => { next = null; return flush(); });
        return next;
      }
      sending = sendAll().finally(() => { sending = null; });
      return sending;
    }

    function setConsent(accepted, oldLog) {
      if (!usable) return;
      const first = consent() === null;
      if (first) post('/consent', { source, accepted }).catch(() => {});
      write(KEYS.consent, accepted ? 'yes' : 'no');
      if (!accepted) { drop(KEYS.outbox); drop(KEYS.visit); return; }
      if (!read(KEYS.player)) write(KEYS.player, uuid());
      if (!read(KEYS.source)) write(KEYS.source, source);
      enqueue(oldLog
        .filter((x) => x && Number.isFinite(x.t) && LOG_TYPES.includes(x.ev))
        .map((x) => buildEvent(x.ev, fromLog(x), x.t, null, true)));
      currentVisit();
      flush();
    }

    async function forget() {
      const player = read(KEYS.player);
      if (!player) return true;
      forgetting = true;
      try {
        await sending;
        const res = await post('/forget', { player_id: player });
        if (!res.ok) return false;
        write(KEYS.consent, 'no');
        for (const k of [KEYS.outbox, KEYS.player, KEYS.source, KEYS.visit]) drop(k);
        return true;
      } catch {
        return false;
      } finally {
        forgetting = false;
      }
    }

    function hidden() { track('page_hidden'); flush(); }
    function visible() { if (measuring()) { currentVisit(); flush(); } }

    visible();
    return { available: () => usable, consent, hasData: () => !!read(KEYS.player), setConsent, track, flush, hidden, visible, forget };
  }

  const Telemetry = { create, fromLog };
  if (typeof module !== 'undefined' && module.exports) module.exports = Telemetry;
  else root.Telemetry = Telemetry;
})(typeof window !== 'undefined' ? window : globalThis);
