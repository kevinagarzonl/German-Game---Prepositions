// The logic of each address. Knows nothing about Azure, so it can be tested on a PC.
const { validateBatch, cleanSource, isUuid, isObject } = require('./validate');

const MAX_BODY_BYTES = 64 * 1024;
// High enough for a whole classroom behind one public IP.
const MAX_PER_MINUTE = 300;

// Counts requests in memory only. The IP is never stored or logged.
function createLimiter(now) {
  let minute = -1;
  let counts = new Map();
  return (ip) => {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) { minute = current; counts = new Map(); }
    const n = (counts.get(ip) || 0) + 1;
    counts.set(ip, n);
    return n <= MAX_PER_MINUTE;
  };
}

const badRequest = (error) => ({ status: 400, body: { error } });

function createHandlers({ query, now, log = console.error }) {
  const allow = createLimiter(now);

  const handler = (run) => async (raw, ip) => {
    if (!allow(ip)) return { status: 429, body: { error: 'too many requests' } };
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return { status: 413, body: { error: 'too large' } };
    let body;
    try { body = JSON.parse(raw); } catch { return badRequest('json'); }
    try {
      return await run(body);
    } catch (e) {
      log('database error', e.code || 'unknown'); // the code only: messages can carry data
      return { status: 503, body: { error: 'unavailable' } };
    }
  };

  return {
    events: handler(async (body) => {
      const batch = validateBatch(body);
      if (!batch.ok) return badRequest(batch.error);
      const { player_id, source, events } = batch.value;
      const { rows } = await query('select app.ingest($1, $2, $3) as accepted', [player_id, source, JSON.stringify(events)]);
      return { status: 202, body: { accepted: rows[0].accepted } };
    }),
    consent: handler(async (body) => {
      if (!isObject(body) || typeof body.accepted !== 'boolean') return badRequest('accepted');
      await query('select app.count_consent($1, $2)', [cleanSource(body.source), body.accepted]);
      return { status: 204 };
    }),
    forget: handler(async (body) => {
      if (!isObject(body) || !isUuid(body.player_id)) return badRequest('player_id');
      await query('select app.forget($1)', [body.player_id]);
      return { status: 204 };
    }),
  };
}

module.exports = { createHandlers };
