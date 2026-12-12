'use strict';
const test = require('node:test');
const assert = require('node:assert');
const commerce = require('../src/commerce');

test('les deux commerces connectés sont listés (Pain Doré et Éternel Délice)', async () => {
  commerce.resetCache();
  const noms = commerce.COMMERCES.map((c) => c.nom);
  assert.deepStrictEqual(noms, ['Pain Doré', 'Éternel Délice']);
  for (const c of commerce.COMMERCES) assert.match(c.app, /^https:\/\/[a-z0-9.-]+\/$/);
});

test('état : en ligne si le site répond, « ne répond pas » sinon, sans planter', async () => {
  commerce.resetCache();
  const vus = [];
  const fetchFn = async (url) => { vus.push(url); if (url.includes('eternel')) throw new Error('hors ligne'); return { ok: true, status: 200 }; };
  const l = await commerce.list({ fetchFn, now: 1000 });
  assert.equal(l.length, 2);
  assert.equal(l[0].enLigne, true); assert.equal(l[0].code, 200);
  assert.equal(l[1].enLigne, false); assert.equal(l[1].code, null);
  assert.deepStrictEqual(vus, commerce.COMMERCES.map((c) => c.app));
});

test('délai dépassé = ne répond pas ; résultat gardé 60 s', async () => {
  commerce.resetCache();
  let n = 0;
  const lent = (url, o) => { n++; return new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('abort')))); };
  const l = await commerce.list({ fetchFn: lent, timeoutMs: 30, now: 5000 });
  assert.ok(l.every((c) => c.enLigne === false));
  await commerce.list({ fetchFn: lent, timeoutMs: 30, now: 30000 });
  assert.equal(n, 2, 'pas de nouvelle vérification avant 60 s');
  await commerce.list({ fetchFn: lent, timeoutMs: 30, now: 70000 });
  assert.equal(n, 4);
});
