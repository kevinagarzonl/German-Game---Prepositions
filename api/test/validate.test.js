const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { validateBatch } = require('../src/validate');
const { event } = require('../../db/test/helpers');

const batch = (events, over = {}) => ({ player_id: randomUUID(), source: 'curso', events, ...over });
const rejects = (name, body) => test(`rechaza ${name}`, () => assert.equal(validateBatch(body).ok, false));

test('acepta un lote válido de 100', () => {
  const body = batch(Array.from({ length: 100 }, () => event()));
  const r = validateBatch(body);
  assert.equal(r.ok, true);
  assert.equal(r.value.events.length, 100);
});

test('descarta campos que no conoce', () => {
  const r = validateBatch(batch([event({ email: 'a@b.c' })]));
  assert.equal('email' in r.value.events[0], false);
});

test('acepta los campos opcionales vacíos', () => {
  const { event_id, type, client_ts } = event({ type: 'visit' });
  assert.equal(validateBatch(batch([{ event_id, type, client_ts }])).ok, true);
});

rejects('un cuerpo nulo', null);
rejects('un código que no es UUID', batch([event()], { player_id: 'kev' }));
rejects('un lote vacío', batch([]));
rejects('un lote de 101', batch(Array.from({ length: 101 }, () => event())));
rejects('un tipo desconocido', batch([event({ type: 'hack' })]));
rejects('un evento nulo', batch([null]));
rejects('una fecha que no es ISO', batch([event({ client_ts: 'ayer' })]));
rejects('un detalle de más de 2 KB', batch([event({ detail: { x: 'a'.repeat(2100) } })]));
rejects('un detalle que es una lista', batch([event({ detail: [] })]));
rejects('un verbo demasiado largo', batch([event({ verb_key: 'a'.repeat(201) })]));
rejects('un nivel que no es entero', batch([event({ level: 1.5 })]));
rejects('caracteres nulos que PostgreSQL no guarda', batch([event({ detail: { x: 'a\u0000b' } })]));
rejects('una fecha imposible', batch([event({ client_ts: '2026-02-31T10:00:00.000Z' })]));
