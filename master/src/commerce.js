'use strict';
// Commerce et services : applications clientes hors SYL-LOGISTIQUE (boulangeries, boutiques…).
// Chaque application garde ses propres données et mots de passe : le Master ne fait qu'afficher le client,
// ouvrir son application et vérifier qu'elle répond. Liste fixe (aucune adresse saisie de l'extérieur).
const COMMERCES = [
  { id: 'pain-dore', nom: 'Pain Doré', type: 'Boulangerie-pâtisserie', etat: "Période d'essai",
    app: 'https://syl-boulangerie-demo.nabysy10.workers.dev/', boutique: 'https://syl-boulangerie-demo.nabysy10.workers.dev/commande/' },
  { id: 'eternel-delice', nom: 'Éternel Délice', type: 'Boulangerie-pâtisserie', etat: 'En service',
    app: 'https://eternel-delice.nabysy10.workers.dev/', boutique: null },
];

let cache = { at: 0, data: null };
async function ping(url, fetchFn, ms) {
  const t0 = Date.now(); const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetchFn(url, { method: 'GET', redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': 'SYL-Master/1 (verification)' } });
    if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
    return { enLigne: r.ok, code: r.status, ms: Date.now() - t0 };
  } catch (e) { return { enLigne: false, code: null, ms: null }; } finally { clearTimeout(timer); }
}
// Liste des commerces avec l'état de chaque application (résultat gardé 60 s pour ne pas solliciter les sites à chaque écran).
async function list({ fetchFn = globalThis.fetch, timeoutMs = 8000, now = Date.now(), maxAgeMs = 60000 } = {}) {
  if (cache.data && now - cache.at < maxAgeMs) return cache.data;
  const etats = await Promise.all(COMMERCES.map((c) => ping(c.app, fetchFn, timeoutMs)));
  const data = COMMERCES.map((c, i) => ({ ...c, ...etats[i], verifieLe: new Date(now).toISOString() }));
  cache = { at: now, data };
  return data;
}
const resetCache = () => { cache = { at: 0, data: null }; };
module.exports = { COMMERCES, list, resetCache };
