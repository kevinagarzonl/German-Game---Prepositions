// What the API accepts. Anything else is rejected before it reaches the database.
const TYPES = new Set(['visit', 'study_start', 'study_end', 'session_start', 'answer', 'session_end', 'page_hidden']);
const TEXT_LIMITS = { session_id: 40, topic: 20, deck: 20, lang: 5, verb_key: 200, game_version: 20 };
const MAX_EVENTS = 100;
const MAX_DETAIL_BYTES = 2048;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isUuid = (v) => typeof v === 'string' && UUID.test(v);
// JavaScript turns 31 February into 3 March; PostgreSQL rejects it. The round trip catches that.
const isIsoDate = (v) => {
  if (typeof v !== 'string' || !ISO.test(v)) return false;
  const d = new Date(v);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 19) === v.slice(0, 19);
};
const missing = (v) => v === undefined || v === null;

// Returns a clean copy with known fields only, or null.
function cleanEvent(e) {
  if (!isObject(e) || !isUuid(e.event_id) || !TYPES.has(e.type) || !isIsoDate(e.client_ts)) return null;
  if (!missing(e.visit_id) && !isUuid(e.visit_id)) return null;
  if (!missing(e.level) && !(Number.isInteger(e.level) && e.level >= 0 && e.level <= 9)) return null;
  const detail = missing(e.detail) ? {} : e.detail;
  if (!isObject(detail)) return null;
  const json = JSON.stringify(detail);
  if (Buffer.byteLength(json) > MAX_DETAIL_BYTES || json.includes('\\u0000')) return null;

  const out = {
    event_id: e.event_id, type: e.type, client_ts: e.client_ts, visit_id: e.visit_id ?? null,
    level: e.level ?? null, imported: e.imported === true, detail,
  };
  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    const v = e[field];
    if (!missing(v) && (typeof v !== 'string' || v.length > max || v.includes('\0'))) return null;
    out[field] = v ?? null;
  }
  return out;
}

const cleanSource = (v) => (typeof v === 'string' && /^[a-z0-9-]{1,20}$/.test(v) ? v : 'directo');

function validateBatch(body) {
  const fail = (error) => ({ ok: false, error });
  if (!isObject(body)) return fail('body');
  if (!isUuid(body.player_id)) return fail('player_id');
  if (!Array.isArray(body.events) || body.events.length < 1 || body.events.length > MAX_EVENTS) return fail('events');
  const events = body.events.map(cleanEvent);
  if (events.includes(null)) return fail('event');
  return { ok: true, value: { player_id: body.player_id, source: cleanSource(body.source), events } };
}

module.exports = { validateBatch, cleanSource, isUuid, isObject };
