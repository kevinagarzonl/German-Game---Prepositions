const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Telemetry = require('../telemetry');

const MIN = 60_000;

function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, map: m };
}

// A server that remembers what it received. status can be a number or 'offline'.
function setup({ storage = fakeStorage(), status = 202, source = 'curso' } = {}) {
  const env = { storage, status, clock: Date.parse('2027-01-10T10:00:00Z'), calls: [], gate: null };
  env.fetch = async (url, opts) => {
    if (env.gate) await env.gate;
    if (env.status === 'offline') throw new TypeError('Failed to fetch');
    env.calls.push({ path: url.replace('http://api', ''), body: JSON.parse(opts.body), keepalive: opts.keepalive, headers: opts.headers });
    return { ok: env.status < 300, status: env.status };
  };
  env.make = () => Telemetry.create({ storage, fetch: env.fetch, now: () => env.clock, uuid: randomUUID, baseUrl: 'http://api', source, version: '3' });
  env.sent = () => env.calls.filter((c) => c.path === '/events').flatMap((c) => c.body.events);
  env.waiting = () => JSON.parse(storage.getItem('praepo-trio-outbox') || '[]');
  return env;
}
const settle = () => new Promise((r) => setTimeout(r, 5));

async function accepted(opts) {
  const env = setup(opts), t = env.make();
  t.setConsent(true, []);
  await t.flush(); await settle();
  env.calls.length = 0;
  return { env, t };
}

test('con "no" solo suma en el contador', async () => {
  const env = setup(), t = env.make();
  t.setConsent(false, [{ t: env.clock, ev: 'answer' }]);
  t.track('answer', { verb_key: 'warten' });
  t.hidden();
  await t.flush(); await settle();
  assert.deepEqual(env.calls.map((c) => [c.path, c.body]), [['/consent', { source: 'curso', accepted: false }]]);
  assert.equal(env.storage.getItem('praepo-trio-player'), null);
  assert.deepEqual(env.waiting(), []);
});

test('sin decisión no guarda ni envía nada', async () => {
  const env = setup(), t = env.make();
  t.track('answer', {}); await t.flush();
  assert.equal(t.consent(), null);
  assert.equal(env.calls.length, 0);
  assert.deepEqual(env.waiting(), []);
});

test('con "sí" envía el historial marcado como importado', async () => {
  const env = setup(), t = env.make();
  const old = { t: Date.parse('2026-12-20T18:00:00Z'), sid: 'abc', ev: 'answer', tp: 'prep', lv: 2, dk: 'set', lang: 'es', k: 'warten', ok: true, ms: 900 };
  t.setConsent(true, [old, { ...old, ok: false }, { ...old, ev: 'session_end' }]);
  await t.flush(); await settle();
  const imported = env.sent().filter((e) => e.imported);
  assert.equal(imported.length, 3);
  const { event_id, ...first } = imported[0];
  assert.deepEqual(first, {
    visit_id: null, session_id: 'abc', type: 'answer', client_ts: '2026-12-20T18:00:00.000Z', topic: 'prep', level: 2,
    deck: 'set', lang: 'es', verb_key: 'warten', game_version: '3', imported: true, detail: { ok: true, ms: 900 },
  });
  assert.equal(env.sent().filter((e) => e.type === 'visit').length, 1);
});

test('cambiar de opinión no vuelve a sumar en el contador', async () => {
  const env = setup(), t = env.make();
  t.setConsent(false, []); t.setConsent(true, []); t.setConsent(false, []);
  await settle();
  assert.equal(env.calls.filter((c) => c.path === '/consent').length, 1);
  assert.equal(t.consent(), 'no');
  assert.deepEqual(env.waiting(), []);
});

test('emite una visita al abrir si ya había aceptado', async () => {
  const { env } = await accepted();
  env.clock += 31 * MIN;
  const again = env.make();
  await again.flush();
  assert.deepEqual(env.sent().map((e) => e.type), ['visit']);
});

test('recargar la página a los pocos minutos sigue siendo la misma visita', async () => {
  const { env, t } = await accepted();
  t.track('answer', {});
  env.clock += 7 * MIN;
  env.make().track('answer', {});
  const [a, b] = env.waiting();
  assert.equal(env.waiting().length, 2);
  assert.equal(a.visit_id, b.visit_id);
});

test('envía al llegar a 10 eventos', async () => {
  const { env, t } = await accepted();
  for (let i = 0; i < 9; i++) t.track('answer', {});
  await settle();
  assert.equal(env.sent().length, 0);
  t.track('answer', {}); await settle();
  assert.equal(env.sent().length, 10);
});

test('envía al terminar la partida', async () => {
  const { env, t } = await accepted();
  t.track('session_end', {}); await settle();
  assert.deepEqual(env.sent().map((e) => e.type), ['session_end']);
});

test('envía al ocultar la página con keepalive', async () => {
  const { env, t } = await accepted();
  t.track('answer', {}); t.hidden(); await settle();
  assert.deepEqual(env.sent().map((e) => e.type), ['answer', 'page_hidden']);
  assert.equal(env.calls[0].keepalive, true);
});

for (const status of ['offline', 429, 503]) {
  test(`conserva los eventos con ${status} y los envía después`, async () => {
    const { env, t } = await accepted();
    env.status = status;
    t.track('answer', {}); await t.flush();
    assert.equal(env.waiting().length, 1);
    env.status = 202; env.calls.length = 0;
    await t.flush();
    assert.equal(env.sent().length, 1);
    assert.deepEqual(env.waiting(), []);
  });
}

test('retira un lote que el servidor rechaza con 400', async () => {
  const { env, t } = await accepted();
  env.status = 400;
  t.track('answer', {}); await t.flush();
  assert.deepEqual(env.waiting(), []);
});

test('un historial largo sale en lotes de 100', async () => {
  const env = setup(), t = env.make();
  t.setConsent(true, Array.from({ length: 250 }, () => ({ t: env.clock, ev: 'answer' })));
  await t.flush(); await settle();
  assert.equal(env.sent().length, 251);
  assert.ok(env.calls.filter((c) => c.path === '/events').every((c) => c.body.events.length <= 100));
});

test('lo que se juega durante un envío no se pierde', async () => {
  const { env, t } = await accepted();
  let open; env.gate = new Promise((r) => { open = r; });
  t.track('answer', { verb_key: 'a' });
  const sending = t.flush();
  t.track('answer', { verb_key: 'b' });
  open(); env.gate = null; await sending; await t.flush();
  assert.deepEqual(env.sent().map((e) => e.verb_key).sort(), ['a', 'b']);
});

test('dos pestañas no pierden eventos', async () => {
  const { env, t } = await accepted();
  const other = env.make();
  t.track('answer', { verb_key: 'a' }); other.track('answer', { verb_key: 'b' });
  await Promise.all([t.flush(), other.flush()]); await t.flush();
  const verbs = new Set(env.sent().map((e) => e.verb_key).filter(Boolean));
  assert.deepEqual([...verbs].sort(), ['a', 'b']);
  assert.deepEqual(env.waiting(), []);
});

test('31 minutos oculta abre otra visita; 29 no', async () => {
  const { env, t } = await accepted();
  const visitOf = () => { t.track('answer', {}); return env.waiting().at(-1).visit_id; };
  const first = visitOf();
  t.hidden(); env.clock += 29 * MIN; t.visible();
  assert.equal(visitOf(), first);
  t.hidden(); env.clock += 31 * MIN; t.visible();
  assert.notEqual(visitOf(), first);
  await t.flush(); await settle();
  assert.equal(env.sent().filter((e) => e.type === 'visit').length, 1);
});

test('sin almacenamiento no mide ni falla', async () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  for (const storage of [broken, null]) {
    const env = setup({ storage }), t = env.make();
    assert.equal(t.available(), false);
    t.setConsent(true, []); t.track('answer', {}); t.hidden(); t.visible(); await t.flush();
    assert.equal(env.calls.length, 0);
  }
});

test('forget borra el código, vacía la espera y deja el permiso en no', async () => {
  const { env, t } = await accepted();
  const player = env.storage.getItem('praepo-trio-player');
  t.track('answer', {});
  assert.equal(await t.forget(), true);
  assert.deepEqual(env.calls.map((c) => [c.path, c.body]), [['/forget', { player_id: player }]]);
  assert.equal(env.storage.getItem('praepo-trio-player'), null);
  assert.equal(t.consent(), 'no');
  assert.deepEqual(env.waiting(), []);
});

test('forget sin red conserva el código para reintentar', async () => {
  const { env, t } = await accepted();
  const player = env.storage.getItem('praepo-trio-player');
  env.status = 'offline';
  assert.equal(await t.forget(), false);
  assert.equal(env.storage.getItem('praepo-trio-player'), player);
});

test('forget espera a que termine un envío en curso', async () => {
  const { env, t } = await accepted();
  let open; env.gate = new Promise((r) => { open = r; });
  t.track('answer', {});
  const sending = t.flush(), forgetting = t.forget();
  open(); env.gate = null; await Promise.all([sending, forgetting]);
  assert.equal(env.calls.at(-1).path, '/forget');
});

test('la espera guarda como máximo 3100 eventos', async () => {
  const { env, t } = await accepted();
  env.status = 'offline';
  const old = Array.from({ length: 3099 }, (_, i) => ({ event_id: String(i) }));
  env.storage.setItem('praepo-trio-outbox', JSON.stringify(old));
  t.track('answer', {}); t.track('answer', {});
  assert.equal(env.waiting().length, 3100);
  assert.equal(env.waiting()[0].event_id, '1');
});

test('el primer canal se conserva', async () => {
  const env = setup({ source: 'curso' }), t = env.make();
  t.setConsent(true, []); await t.flush();
  const later = Telemetry.create({ storage: env.storage, fetch: env.fetch, now: () => env.clock, uuid: randomUUID, baseUrl: 'http://api', source: 'hhl', version: '3' });
  env.calls.length = 0; later.track('answer', {}); await later.flush();
  assert.equal(env.calls[0].body.source, 'curso');
});

test('agrega la llave pública a cada envío', async () => {
  const env = setup();
  const t = Telemetry.create({ storage: env.storage, fetch: env.fetch, now: () => env.clock, uuid: randomUUID, baseUrl: 'http://api', headers: { apikey: 'publica' }, source: 'curso', version: '3' });
  t.setConsent(true, []);
  await t.flush(); await settle();
  assert.ok(env.calls.length >= 2);
  for (const c of env.calls) assert.deepEqual(c.headers, { 'content-type': 'application/json', apikey: 'publica' });
});

test('importa completo el historial más largo que guardaba la versión anterior', async () => {
  const env = setup({ status: 'offline' }), t = env.make();
  t.setConsent(true, Array.from({ length: 3000 }, (_, i) => ({ t: env.clock - i, ev: 'answer', k: 'warten' })));
  await t.flush(); await settle();
  assert.equal(env.waiting().filter((e) => e.imported).length, 3000);
});
