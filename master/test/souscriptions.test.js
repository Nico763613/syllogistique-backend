'use strict';
const test = require('node:test');
const assert = require('node:assert');
const s = require('../src/souscriptions');
const T = (d) => Date.parse(d + 'T10:00:00Z');

test('états : essai, actif, tolérance 7 jours, impayé, décision à 3 mois, suspendu, arrêt', () => {
  assert.equal(s.etat({ trial_end: '2026-12-20' }, T('2026-12-12')).code, 'ESSAI');
  assert.equal(s.etat({ sub_end: '2026-12-31', trial_end: '2026-12-01' }, T('2026-12-12')).code, 'ACTIF');
  assert.equal(s.etat({ sub_end: '2026-12-08' }, T('2026-12-12')).code, 'TOLERANCE');
  assert.equal(s.etat({ sub_end: '2026-12-08' }, T('2026-12-12')).acces, true);
  assert.equal(s.etat({ sub_end: '2026-11-20' }, T('2026-12-12')).code, 'IMPAYE');
  assert.equal(s.etat({ sub_end: '2026-09-01' }, T('2026-12-12')).code, 'DECISION');
  assert.equal(s.etat({ sub_end: '2026-12-31', sub_status: 'SUSPENDU' }, T('2026-12-12')).code, 'SUSPENDU');
  assert.equal(s.etat({ sub_end: '2026-12-31', stop_requested_at: '2026-12-10' }, T('2026-12-12')).acces, true, "l'arrêt garde les droits payés");
  assert.equal(s.etat({ sub_end: '2026-12-01', stop_requested_at: '2026-11-10' }, T('2026-12-12')).code, 'TERMINE');
});
test('période payée : à la suite de la période en cours, sinon dès aujourd’hui', () => {
  assert.deepStrictEqual(s.periode({}, 1, T('2026-12-12')), { debut: '2026-12-12', fin: '2027-01-11' });
  assert.deepStrictEqual(s.periode({ sub_end: '2026-12-20' }, 3, T('2026-12-12')), { debut: '2026-12-21', fin: '2027-03-20' });
  assert.deepStrictEqual(s.periode({ sub_end: '2026-12-01' }, 12, T('2026-12-12')), { debut: '2026-12-12', fin: '2027-12-11' });
  assert.deepStrictEqual(s.periode({ trial_end: '2026-12-20' }, 1, T('2026-12-12')), { debut: '2026-12-21', fin: '2027-01-20' }, 'pas de jours d’essai perdus');
});
test('rappels : essai J-7, échéance J-7, 72 h, J+5, décision', () => {
  assert.equal(s.rappelsDus({ trial_end: '2026-12-19' }, T('2026-12-12'))[0].step, 'ESSAI_J-7');
  assert.equal(s.rappelsDus({ sub_end: '2026-12-19' }, T('2026-12-12'))[0].step, 'J-7');
  assert.equal(s.rappelsDus({ sub_end: '2026-12-15' }, T('2026-12-12'))[0].step, 'J-3');
  assert.equal(s.rappelsDus({ sub_end: '2026-12-07' }, T('2026-12-12'))[0].step, 'J+5');
  assert.equal(s.rappelsDus({ sub_end: '2026-09-01' }, T('2026-12-12'))[0].step, 'J+90');
  assert.equal(s.rappelsDus({ sub_end: '2026-12-15', stop_requested_at: 'x' }, T('2026-12-12')).length, 0);
  assert.equal(s.rappelsDus({ sub_end: '2026-12-15', sub_status: 'REVOQUE' }, T('2026-12-12')).length, 0);
});
test('montants : GNF sans décimales avec séparateurs, et en lettres', () => {
  assert.equal(s.gnf(1500000), '1 500 000 GNF');
  assert.equal(s.enLettres(150000), 'cent cinquante mille'); assert.equal(s.enLettres(2500000), 'deux millions cinq cent mille'); assert.equal(s.enLettres(71), 'soixante et onze');
});
const PL = [{ code: '1M', months: 1, label: '1 mois', discount_pct: 0 }, { code: '3M', months: 3, label: '3 mois', discount_pct: 0 }, { code: '6M', months: 6, label: '6 mois', discount_pct: 10 }, { code: '12M', months: 12, label: '12 mois', discount_pct: 15 }];
test('tarif : prix du secteur seulement s’il est validé, prix propre au client prioritaire, devis et « à partir de » par client', () => {
  const sec = { code: 'BOUTIQUE', price_mode: 'FIXE', monthly_price: 380000, available: true, validated: false };
  assert.equal(s.tarifAbonne({}, null, PL).mensuel, null);
  assert.match(s.tarifAbonne({}, sec, PL).raison, /pas encore validée/);
  assert.deepStrictEqual(s.tarifAbonne({}, { ...sec, validated: true }, PL).durees.map((d) => d.prix), [380000, 1140000, 2052000, 3876000]);
  assert.match(s.tarifAbonne({}, { ...sec, price_mode: 'DEVIS', monthly_price: null, validated: true }, PL).raison, /prix mensuel/);
  assert.match(s.tarifAbonne({}, { ...sec, price_mode: 'A_PARTIR_DE', monthly_price: 1000000, validated: true }, PL).raison, /prix mensuel/);
  assert.match(s.tarifAbonne({}, { ...sec, available: false }, PL).raison, /Bientôt disponible/);
  const c = s.tarifAbonne({ custom_monthly_price: '1500000' }, null, PL); assert.equal(c.source, 'CLIENT'); assert.equal(c.durees[3].prix, 15300000);
  assert.equal(s.grilleSecteur({ code: 'R', label: 'Restaurants', price_mode: 'FIXE', monthly_price: null, available: false }, PL).statut, 'Bientôt disponible');
});
test('messages : texte prêt, durées avec leur prix et la réduction', () => {
  const durees = s.tarifAbonne({ custom_monthly_price: 200000 }, null, PL).durees;
  const m = s.message('RAPPEL_7J', { name: 'Pain Doré' }, { fin: '2026-12-19', plans: durees });
  assert.match(m.subject, /7 jours/); assert.match(m.body, /1 mois : 200 000 GNF/); assert.match(m.body, /6 mois : 1 080 000 GNF \(réduction de 10 % incluse\)/);
  assert.doesNotMatch(s.message('RAPPEL_7J', { name: 'X' }, { fin: '2026-12-19', plans: [] }).body, /formules/);
});
