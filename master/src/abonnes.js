'use strict';
// Mes abonnés : raccordement en lecture seule aux applications commerciales (une base Supabase par client).
// Rien n'est jamais écrit chez le client : le Master appelle la fonction syl_master_apercu(cle) installée dans sa base.
const crypto = require('crypto');

const STATUTS = { ESSAI: 'Essai', ACTIF: 'Actif', SUSPENDU: 'Suspendu', EXPIRE: 'Expiré', REVOQUE: 'Révoqué', A_DEFINIR: 'À définir' };
const ROLES = { admin: 'Gérant(e) principal(e)', coadmin: 'Co-gérant(e)', operator: 'Saisie', seller: 'Vente', producer: 'Production', cashier: 'Caisse', dg: 'Directeur général' };

// Clé de lecture propre à chaque abonné : jamais stockée, recalculée à partir du secret du Master.
const linkKey = (secret, slug) => (secret ? crypto.createHmac('sha256', secret).update('syl-abonne:' + slug).digest('hex') : null);
const keyHash = (key) => crypto.createHash('sha256').update(key).digest('hex');
const slugify = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// Code SQL à installer UNE fois dans la base du client : une seule fonction de lecture, aucune table modifiée.
function installSql(slug, secret) {
  const k = linkKey(secret, slug); if (!k) return null;
  return `-- SYL MASTER : raccordement en LECTURE SEULE de « ${slug} ». Ne modifie aucune table, aucun compte, aucune donnée.
-- Retrait possible à tout moment : drop function if exists public.syl_master_apercu(text);
create or replace function public.syl_master_apercu(p_cle text) returns jsonb
language plpgsql stable security definer set search_path = public, auth, extensions as $$
begin
  if p_cle is null or encode(extensions.digest(p_cle, 'sha256'), 'hex') <> '${keyHash(k)}' then
    raise exception 'acces refuse' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'version', 1, 'genere_le', now(),
    'comptes', coalesce((select jsonb_agg(jsonb_build_object('nom', p.full_name, 'role', p.role, 'suspendu', coalesce((to_jsonb(p)->>'suspended')::boolean, false),
        'cree_le', p.created_at, 'derniere_connexion', u.last_sign_in_at, 'vu_le', to_jsonb(p)->>'last_seen') order by u.last_sign_in_at desc nulls last)
      from public.profiles p left join auth.users u on u.id = p.id), '[]'::jsonb),
    'responsable', (select jsonb_build_object('nom', p.full_name, 'telephone', p.phone) from public.profiles p where p.role = 'admin' order by p.created_at limit 1),
    'saisies_total', (select count(*) from public.records where not deleted),
    'saisies_7j', (select count(*) from public.records where not deleted and updated_at > now() - interval '7 days'),
    'derniere_activite', (select max(updated_at) from public.records)
  );
end $$;
revoke all on function public.syl_master_apercu(text) from public;
grant execute on function public.syl_master_apercu(text) to anon, authenticated;`;
}

async function timed(fetchFn, url, opts, ms) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms); const t0 = Date.now();
  try { const r = await fetchFn(url, { ...opts, signal: ctl.signal }); return { r, ms: Date.now() - t0 }; } finally { clearTimeout(t); }
}
// État technique + aperçu des comptes, sans jamais écrire.
async function inspect(sub, { secret, fetchFn = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const tech = { app: { enLigne: false, ms: null }, base: { enLigne: false, ms: null }, raccorde: false, erreur: null };
  const app = !sub.app_url ? Promise.resolve() : timed(fetchFn, sub.app_url, { headers: { 'user-agent': 'SYL-Master/1' } }, timeoutMs)
    .then(({ r, ms }) => { tech.app = { enLigne: r.ok, ms, code: r.status }; if (r.body && r.body.cancel) r.body.cancel().catch(() => {}); }).catch(() => {});
  let apercu = null;
  const base = (async () => {
    // Entreprise déclarée par une application branchée (protocole SYL-APP/1) : pas de lecture de sa base, l'application remonte son état elle-même.
    if (sub.external_id) { tech.protocole = true; tech.raccorde = !!sub.last_seen_at && Date.now() - new Date(sub.last_seen_at).getTime() < 3 * 3600e3; tech.base = { enLigne: tech.raccorde, ms: null }; if (!tech.raccorde) tech.erreur = "L'application n'a pas donné de nouvelles de cette entreprise depuis plus de 3 heures."; return; }
    if (!sub.db_url || !sub.db_public_key) { tech.erreur = 'Base du client non renseignée.'; return; }
    const key = linkKey(secret, sub.slug);
    if (!key) { tech.erreur = 'Clé de raccordement du Master absente (MASTER_LINK_SECRET).'; return; }
    try {
      const { r, ms } = await timed(fetchFn, sub.db_url.replace(/\/$/, '') + '/rest/v1/rpc/syl_master_apercu',
        { method: 'POST', headers: { apikey: sub.db_public_key, authorization: 'Bearer ' + sub.db_public_key, 'content-type': 'application/json' }, body: JSON.stringify({ p_cle: key }) }, timeoutMs);
      tech.base = { enLigne: r.status < 500, ms, code: r.status };
      if (r.ok) { apercu = await r.json(); tech.raccorde = true; }
      else tech.erreur = r.status === 404 ? 'Raccordement à installer dans la base du client.' : r.status === 401 || r.status === 403 ? 'Clé de raccordement refusée.' : 'La base du client répond avec une erreur (' + r.status + ').';
    } catch (e) { tech.erreur = 'La base du client ne répond pas.'; }
  })();
  await Promise.all([app, base]);
  return { tech, apercu };
}

const DAY = 864e5;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (v) => (v instanceof Date ? `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}` : v || null); // le pilote pg lit une date à minuit heure locale
const daysSince = (d, now) => (d ? Math.floor((now - new Date(d).getTime()) / DAY) : null);
// Guidage : ce qui demande l'attention, du plus urgent au moins urgent, et la prochaine étape conseillée.
function guidance(sub, insp, now = Date.now()) {
  const out = []; const t = insp && insp.tech; const a = insp && insp.apercu;
  if (t && !t.app.enLigne) out.push({ niveau: 'rouge', texte: "L'application ne répond pas.", action: "Ouvrez-la pour vérifier, puis prévenez le responsable si la panne dure." });
  if (t && !t.raccorde) out.push({ niveau: 'orange', texte: t.erreur || 'Raccordement à terminer.', action: 'Terminer le raccordement (code de lecture à installer une fois dans sa base).' });
  const e = sous.etat(sub, now);
  if (sub.external_id) {
    // Abonnement tenu par l'application elle-même : le Master signale, et peut suspendre ou révoquer.
    if (sub.app_status === 'EXPIRE') out.push({ niveau: 'orange', texte: "Abonnement terminé dans l'application.", action: 'Relancez le client pour le renouvellement.' });
    else if (sub.app_sub_end) { const j = Math.round((Date.parse(ymd(sub.app_sub_end) + 'T00:00:00Z') - Date.parse(new Date(now).toISOString().slice(0, 10) + 'T00:00:00Z')) / DAY); if (j >= 0 && j <= 7) out.push({ niveau: 'orange', texte: `Abonnement : fin dans ${j} jour(s) (dans l'application).`, action: "L'application relance le client ; suivez le renouvellement." }); }
    if (['SUSPENDU', 'REVOQUE'].includes(sub.sub_status)) out.push({ niveau: 'rouge', texte: sub.sub_status === 'REVOQUE' ? 'Accès révoqué par le Master.' : 'Accès suspendu par le Master.', action: 'L’application bloque le travail de cette entreprise ; réactivez-la ici quand c’est réglé.' });
    return out.concat(guidanceStop(sub, e));
  }
  if (e.code === 'A_DEFINIR') out.push({ niveau: 'orange', texte: 'Abonnement pas encore commencé.', action: "Démarrez l'essai de 14 jours dans « Abonnement »." });
  if (e.code === 'ESSAI' && e.joursRestants === undefined) out.push({ niveau: 'orange', texte: "Essai sans dates.", action: "Démarrez l'essai de 14 jours pour fixer ses dates." });
  if ((e.code === 'ESSAI' || e.code === 'ACTIF') && e.joursRestants !== undefined && e.joursRestants <= 7) out.push({ niveau: 'orange', texte: `${e.code === 'ESSAI' ? 'Essai' : 'Abonnement'} : fin dans ${e.joursRestants} jour(s).`, action: 'Le rappel part tout seul ; préparez le renouvellement.' });
  if (e.code === 'TOLERANCE') out.push({ niveau: 'orange', texte: `Échéance dépassée de ${e.retard} jour(s), accès encore ouvert.`, action: 'Attendez le paiement ou relancez le client.' });
  if (e.code === 'IMPAYE') out.push({ niveau: 'rouge', texte: `Impayé depuis ${e.retard} jours.`, action: 'Relancez le client ; décision à 3 mois.' });
  if (e.code === 'DECISION') out.push({ niveau: 'rouge', texte: "3 mois d'impayés.", action: 'Décidez : suspendre ou révoquer.' });
  if (sub.stop_requested_at && e.code !== 'TERMINE') out.push({ niveau: 'orange', texte: "Le client a demandé l'arrêt.", action: "L'accès reste ouvert jusqu'à la fin de la période payée." });
  if (Number(sub.paiements_en_attente || 0) > 0) out.push({ niveau: 'rouge', texte: `${sub.paiements_en_attente} paiement(s) à vérifier.`, action: 'Vérifiez la réception, puis confirmez ou refusez.' });
  if (a) {
    const last = (a.comptes || []).map((c) => c.derniere_connexion).filter(Boolean).sort().pop();
    const d = daysSince(last || null, now);
    if (!last) out.push({ niveau: 'orange', texte: "Personne ne s'est encore connecté.", action: 'Appelez le responsable pour l’aider à démarrer.' });
    else if (d >= 3) out.push({ niveau: 'orange', texte: `Aucune connexion depuis ${d} jours.`, action: 'Prenez des nouvelles du client.' });
    if ((a.comptes || []).length <= 1) out.push({ niveau: 'bleu', texte: 'Un seul compte créé.', action: 'Proposez au responsable d’ajouter son personnel.' });
  }
  return out;
}
const sous = require('./souscriptions');
const guidanceStop = (sub, e) => (Number(sub.paiements_en_attente || 0) > 0 ? [{ niveau: 'rouge', texte: `${sub.paiements_en_attente} paiement(s) à vérifier.`, action: 'Vérifiez la réception, puis confirmez ou refusez.' }] : []);

function summarize(sub, insp, now = Date.now()) {
  const a = insp && insp.apercu; const comptes = (a && a.comptes) || [];
  const last = comptes.map((c) => c.derniere_connexion).filter(Boolean).sort().pop() || null;
  const g = guidance(sub, insp, now);
  return {
    id: Number(sub.id), identifiant: identifiant(sub.id), slug: sub.slug, nom: sub.name, type: sub.business_type, ville: sub.city, app: sub.app_url, boutique: sub.shop_url,
    abonnement: (() => { const e = sous.etat(sub, now); return { statut: e.code, libelle: e.libelle, tag: e.tag, acces: e.acces, joursRestants: e.joursRestants ?? null, retard: e.retard ?? null, formule: sub.plan, debut: ymd(sub.sub_start), fin: ymd(sub.sub_end), essaiDebut: ymd(sub.trial_start), essaiFin: ymd(sub.trial_end), prix: Number(sub.monthly_price || 0), devise: sub.currency, arret: sub.stop_requested_at || null, arretMotif: sub.stop_reason || null, enAttente: Number(sub.paiements_en_attente || 0), secteur: sub.sector_code || null, prixMensuelPropre: sub.custom_monthly_price ? Number(sub.custom_monthly_price) : null, dureeChoisie: sub.preferred_plan || null }; })(),
    application: sub.app_code ? { code: sub.app_code, externe: !!sub.external_id, statut: sub.app_status || null, fin: ymd(sub.app_sub_end) || null, utilisateurs: sub.users_count == null ? null : Number(sub.users_count), vu: sub.last_seen_at || null } : null,
    email: sub.email || null,
    responsable: (a && a.responsable && a.responsable.nom) ? { nom: a.responsable.nom, telephone: a.responsable.telephone || sub.manager_phone || null, source: 'base' } : { nom: sub.manager_name || null, telephone: sub.manager_phone || null, source: 'fiche' },
    technique: insp ? insp.tech : null,
    comptes: comptes.map((c) => ({ nom: c.nom, role: ROLES[c.role] || c.role, suspendu: !!c.suspendu, derniereConnexion: c.derniere_connexion || null })),
    nbComptes: a ? comptes.length : null, derniereConnexion: last, saisies7j: a ? Number(a.saisies_7j || 0) : null, saisiesTotal: a ? Number(a.saisies_total || 0) : null, derniereActivite: a ? a.derniere_activite || null : null,
    alertes: g, prochaineEtape: g[0] ? g[0].action : 'Tout est en ordre.', source: sub.source, creeLe: sub.created_at,
  };
}

// Liste avec état en direct (gardé 60 s par abonné pour ne pas solliciter les bases à chaque écran)
const cache = new Map();
async function inspectCached(sub, opts = {}) {
  const now = opts.now || Date.now(); const c = cache.get(sub.slug);
  if (!opts.fresh && c && now - c.at < 60000) return c.v;
  const v = await inspect(sub, opts); cache.set(sub.slug, { at: now, v }); return v;
}
const resetCache = () => cache.clear();

// Inscription automatique (formulaire en ligne ou paiement confirmé) : contrôle des champs
function cleanSignup(b) {
  const s = (v, n = 200) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim().slice(0, n));
  const url = (v) => { const t = s(v, 300); return t && /^https:\/\/[a-z0-9.-]+(\/[^\s]*)?$/i.test(t) ? t : null; };
  const name = s(b.nom || b.name, 120); const app = url(b.app || b.appUrl);
  if (!name || !app) return { error: 'Nom de l’entreprise et adresse https de l’application obligatoires.' };
  const paid = b.paiement === true || b.paid === true;
  return { slug: slugify(b.slug || name), name, business_type: s(b.type, 60) || 'Commerce', city: s(b.ville || b.city, 80), app_url: app, shop_url: url(b.boutique),
    db_url: url(b.base || b.dbUrl), db_public_key: s(b.cle_publique || b.dbPublicKey, 400), plan: s(b.formule || b.plan, 60) || (paid ? 'Mensuel' : 'Essai'),
    sub_status: 'A_DEFINIR', manager_name: s(b.responsable, 120), manager_phone: s(b.telephone, 40), source: paid ? 'PAIEMENT' : 'INSCRIPTION', categorie: s(b.categorie, 60), duree: s(b.duree, 10) };
}
const identifiant = (id) => 'SYL-ENT-' + String(id).padStart(6, '0');
module.exports = { identifiant, STATUTS, ROLES, linkKey, keyHash, slugify, installSql, inspect, inspectCached, resetCache, guidance, summarize, cleanSignup };
