'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ab = require('../src/abonnes');

const SUB = { id: 1, slug: 'pain-dore', name: 'Pain Doré', business_type: 'Boulangerie-pâtisserie', app_url: 'https://app.example/', db_url: 'https://base.example', db_public_key: 'pub', sub_status: 'ESSAI', plan: 'Essai', manager_name: 'M. François' };

test('clé propre à chaque abonné, stable, et absente du code SQL (seule son empreinte y figure)', () => {
  const k1 = ab.linkKey('s'.repeat(40), 'pain-dore'), k2 = ab.linkKey('s'.repeat(40), 'eternel-delice');
  assert.notEqual(k1, k2); assert.equal(k1, ab.linkKey('s'.repeat(40), 'pain-dore')); assert.equal(ab.linkKey('', 'x'), null);
  const sql = ab.installSql('pain-dore', 's'.repeat(40));
  assert.ok(!sql.includes(k1)); assert.ok(sql.includes(ab.keyHash(k1)));
  assert.doesNotMatch(sql, /\b(insert|update|delete|truncate|drop table|alter table)\b/i, 'lecture seule');
});

test('raccordé : comptes, responsable lu dans la base, dernière connexion', async () => {
  const fetchFn = async (url) => url.includes('/rpc/')
    ? { ok: true, status: 200, json: async () => ({ comptes: [{ nom: 'François', role: 'admin', derniere_connexion: '2026-12-12T10:00:00Z' }], responsable: { nom: 'François', telephone: '620' }, saisies_7j: 3, saisies_total: 9 }) }
    : { ok: true, status: 200 };
  const insp = await ab.inspect(SUB, { secret: 's'.repeat(40), fetchFn });
  const s = ab.summarize(SUB, insp, Date.parse('2026-12-12T12:00:00Z'));
  assert.equal(s.technique.raccorde, true); assert.equal(s.nbComptes, 1); assert.equal(s.responsable.source, 'base'); assert.equal(s.comptes[0].role, 'Gérant(e) principal(e)');
  assert.ok(s.alertes.some((a) => /Un seul compte/.test(a.texte)));
});

test('guidage : panne, raccordement manquant, abonnement à définir ou bientôt terminé, client inactif', async () => {
  const down = async (url) => { if (url.includes('/rpc/')) return { ok: false, status: 404 }; throw new Error('hors ligne'); };
  const insp = await ab.inspect({ ...SUB, sub_status: 'A_DEFINIR' }, { secret: 's'.repeat(40), fetchFn: down });
  const g = ab.guidance({ ...SUB, sub_status: 'A_DEFINIR' }, insp);
  assert.equal(g[0].niveau, 'rouge'); assert.ok(g.some((x) => /Raccordement à installer/.test(x.texte))); assert.ok(g.some((x) => /pas encore commencé/.test(x.texte)));
  const now = Date.parse('2026-12-12T12:00:00Z');
  const fin = ab.guidance({ ...SUB, sub_end: new Date(2026, 11, 15) }, null, now); assert.ok(fin.some((x) => /fin dans 3 jour/.test(x.texte)));
  const vieux = ab.guidance(SUB, { tech: { app: { enLigne: true }, raccorde: true }, apercu: { comptes: [{ derniere_connexion: '2026-12-01T00:00:00Z' }, {}] } }, now);
  assert.ok(vieux.some((x) => /Aucune connexion depuis 11 jours/.test(x.texte)));
  const sans = await ab.inspect(SUB, { secret: '', fetchFn: async () => ({ ok: true, status: 200 }) });
  assert.equal(sans.tech.raccorde, false); assert.match(sans.tech.erreur, /MASTER_LINK_SECRET/);
});

test('inscription automatique : champs contrôlés, un paiement déclaré n’active jamais rien', () => {
  assert.ok(ab.cleanSignup({ nom: 'X' }).error); assert.ok(ab.cleanSignup({ nom: 'X', app: 'http://pas-https.example' }).error);
  const f = ab.cleanSignup({ nom: 'Boulangerie Été', app: 'https://b.example/', paiement: true });
  assert.equal(f.slug, 'boulangerie-ete'); assert.equal(f.sub_status, 'A_DEFINIR'); assert.equal(f.source, 'PAIEMENT');
  assert.equal(ab.cleanSignup({ nom: 'Y', app: 'https://y.example/' }).sub_status, 'A_DEFINIR');
});
