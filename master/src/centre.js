'use strict';
// Centre de contrôle du Master : registre des applications, protocole commun SYL-APP v1, notifications du propriétaire.
// Règles : aucune application n'est déclarée « connectée » sans un échange réel ; aucune notification sans un événement réel ;
// une application ne remonte que l'état de ses entreprises (nom, ville, statut, échéance, nombre d'utilisateurs, responsable),
// jamais leurs données commerciales (ventes, caisse, stock…).
const crypto = require('crypto');

const PROTOCOLE = 'SYL-APP/1';
const FENETRE_MS = 5 * 60 * 1000;        // une requête signée vaut 5 minutes
const SILENCE_MS = 3 * 3600 * 1000;      // une application qui ne s'est pas manifestée depuis 3 h est « sans nouvelles »
const KINDS = ['INSCRIPTION', 'PAIEMENT_DECLARE', 'ASSISTANCE', 'INCIDENT', 'ERREUR', 'INFO'];

// Clé d'une application : jamais stockée, recalculée à partir de MASTER_LINK_SECRET (comme les clés de raccordement).
const cleApp = (secret, code, version = 1) => crypto.createHmac('sha256', secret).update(`syl-app:${code}:${version}`).digest('hex');
const signer = (cle, temps, nonce, corps) => crypto.createHmac('sha256', cle).update(`${temps}.${nonce}.${corps}`).digest('hex');
const egal = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// Vérifie une requête signée. Renvoie { app } ou { status, error }.
async function verifier(pool, secret, h, corps, now = Date.now()) {
  if (!secret) return { status: 503, error: 'Protocole indisponible : MASTER_LINK_SECRET non défini.' };
  const code = String(h['x-syl-app'] || ''), temps = Number(h['x-syl-time']), nonce = String(h['x-syl-nonce'] || ''), sig = String(h['x-syl-signature'] || '');
  if (!/^[A-Z0-9-]{2,40}$/.test(code) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(sig) || !Number.isFinite(temps)) return { status: 401, error: 'Requête non signée.' };
  if (Math.abs(now - temps) > FENETRE_MS) return { status: 401, error: 'Heure de la requête hors délai.' };
  const app = (await pool.query('select * from master_apps where code=$1', [code])).rows[0];
  if (!app || app.status === 'RETIREE') return { status: 401, error: 'Application inconnue.' };
  if (!egal(signer(cleApp(secret, code, app.key_version), temps, nonce, corps), sig)) return { status: 401, error: 'Signature refusée.' };
  if (app.status === 'SUSPENDUE') return { status: 403, error: 'Application suspendue par le propriétaire.' };
  await pool.query("delete from master_app_nonces where at < now() - interval '1 day'");
  const n = await pool.query('insert into master_app_nonces(app_code, nonce) values ($1,$2) on conflict do nothing returning nonce', [code, nonce]);
  if (!n.rowCount) return { status: 409, error: 'Requête déjà reçue.' };
  return { app };
}

const txt = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n));
const ent = (v, max = 1e6) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= 0 && x <= max ? x : null; };
const jour = (v) => { if (v === undefined || v === null || v === '') return null; const d = typeof v === 'number' ? new Date(v) : new Date(String(v)); return isNaN(d) ? null : d.toISOString().slice(0, 10); };
const STATUTS_APP = { actif: 'ACTIF', active: 'ACTIF', essai: 'ESSAI', suspendu: 'SUSPENDU', expire: 'EXPIRE', termine: 'EXPIRE' };

// Synchronisation : l'application déclare sa version et ses entreprises ; le Master répond par ses décisions (suspension, révocation).
async function synchroniser(pool, app, b, alerte) {
  const version = txt(b.version, 40);
  const liste = Array.isArray(b.entreprises) ? b.entreprises.slice(0, 2000) : [];
  const nouvelles = [];
  for (const e of liste) {
    const id = txt(e.id, 80), nom = txt(e.nom, 120);
    if (!id || !nom) continue;
    const vals = [app.code, id, nom, txt(e.ville, 80), txt(e.responsable, 120), txt(e.telephone, 40), ent(e.utilisateurs, 100000),
      STATUTS_APP[String(e.statut || '').toLowerCase()] || null, jour(e.fin), txt(e.categorie, 60)];
    const r = await pool.query(`insert into master_subscribers(slug, name, business_type, city, app_url, plan, sub_status, manager_name, manager_phone, source, app_code, external_id, users_count, app_status, app_sub_end, sector_code, last_seen_at)
      values (lower($1) || '-' || substr(md5($2), 1, 10), $3, (select category from master_apps where code=$1), $4, (select base_url from master_apps where code=$1), 'Application', 'A_DEFINIR', $5, $6, 'APPLICATION', $1, $2, $7, $8, $9::date,
        (select code from master_sectors where code=$10), now())
      on conflict (app_code, external_id) where external_id is not null do update set name=excluded.name, city=coalesce(excluded.city, master_subscribers.city),
        manager_name=coalesce(excluded.manager_name, master_subscribers.manager_name), manager_phone=coalesce(excluded.manager_phone, master_subscribers.manager_phone),
        users_count=coalesce(excluded.users_count, master_subscribers.users_count), app_status=coalesce(excluded.app_status, master_subscribers.app_status),
        app_sub_end=coalesce(excluded.app_sub_end, master_subscribers.app_sub_end), last_seen_at=now(), updated_at=now()
      returning id, (xmax = 0) as nouveau, name`, vals);
    if (r.rows[0] && r.rows[0].nouveau) nouvelles.push(r.rows[0]);
  }
  await pool.query("update master_apps set last_seen_at=now(), last_version=coalesce($2, last_version), last_error=null, silence_signale=false, updated_at=now() where code=$1", [app.code, version]);
  for (const n of nouvelles) {
    await pool.query('insert into master_sub_events(subscriber_id, kind, detail) values ($1,$2,$3)', [n.id, 'ENTREPRISE_DECLAREE', app.name]);
    await alerte('ent-' + n.id, `Nouvelle entreprise — ${n.name}`, `${app.name} a déclaré une nouvelle entreprise : ${n.name}.\nOuvrez « Mes abonnés » dans le Master.`, { niveau: 'info', ecran: 'abonne', ref: n.id });
  }
  const decisions = (await pool.query("select external_id as id, sub_status from master_subscribers where app_code=$1 and external_id is not null and sub_status in ('SUSPENDU','REVOQUE')", [app.code])).rows
    .map((d) => ({ id: d.id, acces: false, statut: d.sub_status === 'REVOQUE' ? 'revoque' : 'suspendu' }));
  return { ok: true, protocole: PROTOCOLE, recues: liste.length, nouvelles: nouvelles.length, decisions, heure: new Date().toISOString() };
}

// Décision du Master pour une entreprise (l'application garde son propre abonnement ; le Master peut suspendre ou révoquer).
async function licence(pool, app, b) {
  const id = txt(b.id, 80); if (!id) return { status: 400, body: { error: 'Identifiant de l’entreprise manquant.' } };
  const s = (await pool.query('select sub_status from master_subscribers where app_code=$1 and external_id=$2', [app.code, id])).rows[0];
  await pool.query('update master_apps set last_seen_at=now(), silence_signale=false where code=$1', [app.code]);
  if (!s) return { status: 200, body: { id, connue: false, acces: true, statut: 'inconnue' } };
  const bloque = ['SUSPENDU', 'REVOQUE'].includes(s.sub_status);
  return { status: 200, body: { id, connue: true, acces: !bloque, statut: bloque ? (s.sub_status === 'REVOQUE' ? 'revoque' : 'suspendu') : 'autorise' } };
}

// Événement venu d'une application (inscription, assistance, incident…) : enregistré et signalé au propriétaire.
async function evenement(pool, app, b, alerte) {
  const kind = String(b.type || '').toUpperCase(); if (!KINDS.includes(kind)) return { status: 400, body: { error: 'Type d’événement inconnu.' } };
  const msg = txt(b.message, 1000) || '';
  const sub = b.entreprise ? (await pool.query('select id, name from master_subscribers where app_code=$1 and external_id=$2', [app.code, txt(b.entreprise, 80)])).rows[0] : null;
  const recent = (await pool.query("select count(*)::int n from master_app_events where app_code=$1 and at > now() - interval '1 hour'", [app.code])).rows[0].n;
  if (recent >= 120) return { status: 429, body: { error: 'Trop d’événements.' } };
  const ev = (await pool.query('insert into master_app_events(app_code, subscriber_id, kind, message) values ($1,$2,$3,$4) returning id', [app.code, sub ? sub.id : null, kind, msg])).rows[0];
  if (sub) await pool.query('insert into master_sub_events(subscriber_id, kind, detail) values ($1,$2,$3)', [sub.id, 'APP_' + kind, msg.slice(0, 300)]);
  await pool.query('update master_apps set last_seen_at=now(), silence_signale=false where code=$1', [app.code]);
  const T = { INSCRIPTION: 'Nouvelle inscription', PAIEMENT_DECLARE: 'Paiement à vérifier', ASSISTANCE: 'Demande d’assistance', INCIDENT: 'Incident technique', ERREUR: 'Erreur importante', INFO: 'Information' };
  const niveau = ['INCIDENT', 'ERREUR'].includes(kind) ? 'urgent' : ['ASSISTANCE', 'PAIEMENT_DECLARE', 'INSCRIPTION'].includes(kind) ? 'attention' : 'info';
  await alerte('app-ev-' + ev.id, `${T[kind]} — ${app.name}${sub ? ' — ' + sub.name : ''}`, msg || T[kind], { niveau, ecran: sub ? 'abonne' : 'applications', ref: sub ? sub.id : null });
  return { status: 200, body: { ok: true, id: Number(ev.id) } };
}

// Applications sans nouvelles : signalées une seule fois par silence.
async function surveiller(pool, alerte, now = Date.now()) {
  const { rows } = await pool.query("select * from master_apps where connection='PROTOCOLE' and status='ACTIVE' and last_seen_at is not null and last_seen_at < $1 and not silence_signale", [new Date(now - SILENCE_MS)]);
  for (const a of rows) {
    await pool.query('update master_apps set silence_signale=true where code=$1', [a.code]);
    await alerte('app-silence-' + a.code, `Application sans nouvelles — ${a.name}`, `${a.name} ne s'est pas manifestée depuis ${new Date(a.last_seen_at).toISOString().slice(0, 16).replace('T', ' ')} (UTC). Vérifiez qu'elle est en ligne.`, { niveau: 'urgent', ecran: 'applications' });
  }
  return rows.length;
}

// État d'une application pour l'écran du Master (calculé, jamais déclaré).
function connexion(app, stats, now = Date.now()) {
  if (app.status === 'RETIREE') return { code: 'RETIREE', libelle: 'Retirée', tag: 'gris' };
  if (app.status === 'EN_ATTENTE') return { code: 'EN_ATTENTE', libelle: 'En attente de branchement', tag: 'gris' };
  if (app.status === 'SUSPENDUE') return { code: 'SUSPENDUE', libelle: 'Suspendue', tag: 'rouge' };
  const vu = app.connection === 'LICENCE' ? stats.dernierControle : app.connection === 'LECTURE' ? null : app.last_seen_at;
  if (app.connection === 'LECTURE') return stats.raccordes ? { code: 'CONNECTEE', libelle: `Raccordée en lecture (${stats.raccordes}/${stats.entreprises})`, tag: 'vert' } : { code: 'EN_ATTENTE', libelle: 'Raccordement à installer', tag: 'orange' };
  if (!vu) return { code: 'JAMAIS', libelle: 'Jamais connectée', tag: 'orange' };
  return now - new Date(vu).getTime() > SILENCE_MS ? { code: 'SILENCE', libelle: 'Sans nouvelles', tag: 'rouge', vu } : { code: 'CONNECTEE', libelle: 'Connectée', tag: 'vert', vu };
}

// Notifications du propriétaire : chaque ligne vient d'un événement réel ; une alerte répétée (même clé, non lue, < 6 h) n'est pas dupliquée.
function centreNotifications(pool, externe) {
  return async function alerte(kind, titre, texte, opts = {}) {
    try {
      const d = await pool.query("select 1 from master_notifications where kind=$1 and read_at is null and at > now() - interval '6 hours'", [kind]);
      if (!d.rowCount) await pool.query('insert into master_notifications(kind, level, title, body, screen, ref) values ($1,$2,$3,$4,$5,$6)',
        [String(kind).slice(0, 120), opts.niveau || niveauDe(kind, titre), String(titre).replace(/^SYL MASTER — /, '').slice(0, 200), String(texte || '').slice(0, 2000), opts.ecran || null, opts.ref || null]);
    } catch (e) { /* la notification ne doit jamais bloquer l'opération */ }
    return externe ? externe(kind, titre, texte).catch(() => ({ sent: [] })) : { sent: [] };
  };
}
function niveauDe(kind, titre) {
  if (/^(braka|backup|app-silence|incident)/.test(kind) || /décision|injoignable|retard|en retard|impayé/i.test(titre)) return 'urgent';
  if (/^(pay-|charge-|sub-rappel|sub-stop|demande-|abonne-)/.test(kind)) return 'attention';
  return 'info';
}

module.exports = { PROTOCOLE, FENETRE_MS, SILENCE_MS, cleApp, signer, verifier, synchroniser, licence, evenement, surveiller, connexion, centreNotifications, niveauDe };
