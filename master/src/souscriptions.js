'use strict';
// Abonnements des abonnés : essai, formules, paiements confirmés, rappels, impayés, arrêt, messages.
// Règle d'or : un abonnement ne s'active que par un paiement CONFIRMÉ (par le propriétaire, ou plus tard par le prestataire de paiement).
const { addMonths } = require('./finance');

const DAY = 864e5;
const ESSAI_JOURS = 14;
const TOLERANCE_JOURS = 7;      // tolérance commerciale : l'accès reste ouvert
const PLAFOND_JOURS = 90;       // plafond : 3 mois d'impayés → décision du propriétaire
const pad = (n) => String(n).padStart(2, '0');
const ymd = (v) => { if (!v) return null; if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`; return String(v).slice(0, 10); };
const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10); // Conakry = UTC
const diffDays = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / DAY); // a - b
const plusDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const gnf = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ') + ' GNF');

// État réel calculé à un seul endroit
function etat(sub, now = Date.now()) {
  const t = today(now), fin = ymd(sub.sub_end), essai = ymd(sub.trial_end);
  const stop = !!sub.stop_requested_at;
  if (sub.sub_status === 'REVOQUE') return { code: 'REVOQUE', libelle: 'Révoqué', tag: 'rouge', acces: false, stop };
  if (sub.sub_status === 'SUSPENDU') return { code: 'SUSPENDU', libelle: 'Suspendu', tag: 'rouge', acces: false, stop };
  if (fin && fin >= t) { const j = diffDays(fin, t); return { code: 'ACTIF', libelle: stop ? 'Actif (arrêt demandé)' : 'Actif', tag: 'vert', acces: true, fin, joursRestants: j, stop }; }
  if (!fin && essai && essai >= t) { const j = diffDays(essai, t); return { code: 'ESSAI', libelle: 'Essai', tag: 'bleu', acces: true, fin: essai, joursRestants: j, stop }; }
  const last = fin || essai;
  if (last) {
    const retard = diffDays(t, last);
    if (stop) return { code: 'TERMINE', libelle: 'Terminé (arrêt demandé)', tag: 'gris', acces: false, fin: last, retard, stop };
    if (retard <= TOLERANCE_JOURS) return { code: 'TOLERANCE', libelle: 'Expiré, en tolérance', tag: 'orange', acces: true, fin: last, retard, stop };
    if (retard < PLAFOND_JOURS) return { code: 'IMPAYE', libelle: 'Impayé', tag: 'rouge', acces: false, fin: last, retard, stop };
    return { code: 'DECISION', libelle: 'Impayé 3 mois : décision', tag: 'rouge', acces: false, fin: last, retard, stop };
  }
  if (sub.sub_status === 'ESSAI') return { code: 'ESSAI', libelle: 'Essai (dates à fixer)', tag: 'bleu', acces: true, stop };
  return { code: 'A_DEFINIR', libelle: 'À définir', tag: 'orange', acces: true, stop };
}

// Période couverte par un paiement : commence à la fin de la période déjà payée (si elle court encore), sinon aujourd'hui
function periode(sub, months, now = Date.now()) {
  const t = today(now), fin = ymd(sub.sub_end), essai = ymd(sub.trial_end);
  // payé pendant l'essai : la période commence après l'essai (le client ne perd aucun jour)
  const debut = fin ? (fin >= t ? plusDays(fin, 1) : t) : (essai && essai >= t ? plusDays(essai, 1) : t);
  const finNouvelle = plusDays(ymd(addMonths(debut + 'T00:00:00Z', months)), -1);
  return { debut, fin: finNouvelle };
}

// Rappels attendus à une date donnée
function rappelsDus(sub, now = Date.now()) {
  const t = today(now), out = [], fin = ymd(sub.sub_end), essai = ymd(sub.trial_end);
  if (['REVOQUE', 'SUSPENDU'].includes(sub.sub_status)) return out;
  if (!fin && essai) { const d = diffDays(essai, t); if (d <= 7 && d >= 0) out.push({ due: essai, step: 'ESSAI_J-7', kind: 'RAPPEL_ESSAI' }); }
  if (fin && !sub.stop_requested_at) {
    const d = diffDays(fin, t);
    if (d <= 7 && d > 3) out.push({ due: fin, step: 'J-7', kind: 'RAPPEL_7J' });
    if (d <= 3 && d >= 0) out.push({ due: fin, step: 'J-3', kind: 'RAPPEL_72H' });
    if (d <= -5 && d > -PLAFOND_JOURS) out.push({ due: fin, step: 'J+5', kind: 'RETARD' });
    if (d <= -PLAFOND_JOURS) out.push({ due: fin, step: 'J+90', kind: 'DECISION' });
  }
  if (!fin && essai && !sub.stop_requested_at) { const d = diffDays(essai, t); if (d <= -5 && d > -PLAFOND_JOURS) out.push({ due: essai, step: 'J+5', kind: 'RETARD' }); }
  return out;
}

// Textes des messages au client (rédigés automatiquement)
function message(kind, sub, x = {}) {
  const n = sub.name;
  const offre = (x.plans || []).filter((p) => p.prix).map((p) => `- ${p.label} : ${gnf(p.prix)}${p.remise ? ` (réduction de ${p.remisePct} % incluse)` : ''}`).join('\n');
  const prop = offre ? `\n\nNos formules :\n${offre}\nVous pouvez renouveler depuis « Mon abonnement » dans votre application.` : '';
  const T = {
    ESSAI_OUVERT: [`Bienvenue : votre essai de ${ESSAI_JOURS} jours commence`, `Bonjour ${n},\n\nVotre période d'essai de ${ESSAI_JOURS} jours a commencé le ${x.debut} et se termine le ${x.fin}.${prop}`],
    RAPPEL_ESSAI: [`Votre essai se termine le ${x.fin}`, `Bonjour ${n},\n\nVotre période d'essai se termine le ${x.fin}. Pour continuer sans interruption, choisissez une formule.${prop}`],
    RAPPEL_7J: [`Votre abonnement se termine dans 7 jours`, `Bonjour ${n},\n\nVotre abonnement se termine le ${x.fin}. Pensez à le renouveler.${prop}`],
    RAPPEL_72H: [`Votre abonnement se termine dans 3 jours`, `Bonjour ${n},\n\nVotre abonnement se termine le ${x.fin}. Renouvelez-le pour éviter une interruption.${prop}`],
    RETARD: [`Votre abonnement est arrivé à échéance`, `Bonjour ${n},\n\nVotre abonnement s'est terminé le ${x.fin}. Vos données sont conservées. Renouvelez-le pour continuer.${prop}`],
    PAIEMENT_CONFIRME: [`Paiement confirmé — facture ${x.facture}`, `Bonjour ${n},\n\nNous confirmons votre paiement de ${gnf(x.montant)} (${x.formule}), référence ${x.reference || '—'}.\nVotre abonnement est valable du ${x.debut} au ${x.fin}.\nFacture n° ${x.facture}.\n\nMerci de votre confiance.`],
    ARRET_DEMANDE: [`Demande d'arrêt enregistrée`, `Bonjour ${n},\n\nVotre demande d'arrêt est enregistrée. Votre accès reste ouvert jusqu'au ${x.fin || 'terme de la période réglée'}.`],
    SUSPENSION: [`Votre accès est suspendu`, `Bonjour ${n},\n\nVotre accès est suspendu. Vos données sont conservées. Contactez-nous pour le réactiver.`],
    REACTIVATION: [`Votre accès est réactivé`, `Bonjour ${n},\n\nVotre accès est de nouveau ouvert.`],
  };
  const [subject, body] = T[kind] || [kind, ''];
  return { subject, body };
}

// Envoi au client par un canal réellement configuré (e-mail Brevo) ; sinon le message est gardé comme « non envoyé »
async function envoyerClient(pool, sub, kind, extra, { send, env = process.env } = {}) {
  const { subject, body } = message(kind, sub, extra);
  let status = 'NON_ENVOYE', channel = null, recipient = null;
  if (sub.email && env.BREVO_API_KEY && env.MAIL_FROM && send) {
    channel = 'email'; recipient = sub.email;
    status = (await send(sub.email, subject, body).catch(() => false)) ? 'ENVOYE' : 'ECHEC';
  }
  await pool.query('insert into master_sub_messages(subscriber_id, kind, channel, recipient, status, subject, body) values ($1,$2,$3,$4,$5,$6,$7) returning id', [sub.id, kind, channel, recipient, status, subject, body]);
  return status;
}
const evenement = (pool, id, kind, detail) => pool.query('insert into master_sub_events(subscriber_id, kind, detail) values ($1,$2,$3) returning id', [id, kind, detail || null]);
const plans = async (pool) => (await pool.query('select code, months, label, discount_pct from master_plans order by months')).rows;
const secteurs = async (pool) => (await pool.query('select * from master_sectors order by sort, label')).rows.map((x) => ({ ...x, monthly_price: x.monthly_price === null ? null : Number(x.monthly_price) }));

// Calcul automatique : prix mensuel × nombre de mois, moins la réduction de la durée, arrondi au franc
function prix(mensuel, plan) {
  const base = Number(mensuel) * plan.months; const remise = Math.round(base * (plan.discount_pct || 0) / 100);
  return { code: plan.code, label: plan.label, months: plan.months, remisePct: plan.discount_pct || 0, base, remise, prix: base - remise };
}
// Grille complète d'un secteur (catalogue)
function grilleSecteur(sec, pl) {
  const out = { code: sec.code, activite: sec.activity_code, activiteLibelle: sec.activity_label, libelle: sec.label, description: sec.description, mode: sec.price_mode, mensuel: sec.monthly_price, disponible: sec.available, valide: sec.validated };
  if (!sec.available) return { ...out, statut: 'Bientôt disponible', durees: [] };
  if (sec.price_mode === 'DEVIS' || sec.monthly_price === null) return { ...out, statut: sec.price_mode === 'DEVIS' ? 'Sur devis' : 'Prix à fixer', durees: [] };
  return { ...out, statut: sec.price_mode === 'A_PARTIR_DE' ? 'À partir de' : 'Prix fixe', durees: pl.map((p) => prix(sec.monthly_price, p)) };
}
async function catalogue(pool) {
  const pl = await plans(pool); const secteursG = (await secteurs(pool)).map((x) => grilleSecteur(x, pl));
  const activites = [];
  for (const x of secteursG) { let a = activites.find((y) => y.code === x.activite); if (!a) activites.push(a = { code: x.activite, libelle: x.activiteLibelle, categories: [] }); a.categories.push(x); }
  return { durees: pl, secteurs: secteursG, activites };
}
// Demande d'inscription (page des offres) : le prix est recalculé ici, jamais repris du navigateur ; rien n'est activé
async function demande(pool, b) {
  const s = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim().slice(0, n));
  const nom = s(b.nom, 120), tel = s(b.telephone, 40);
  if (!nom || !tel || !/^[+0-9 ().-]{6,20}$/.test(tel)) throw Object.assign(new Error("Indiquez le nom de l'entreprise et un numéro de téléphone valide."), { status: 400 });
  const mail = s(b.email, 120); if (mail && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(mail)) throw Object.assign(new Error('Adresse e-mail invalide.'), { status: 400 });
  const sec = (await pool.query('select * from master_sectors where code=$1', [String(b.categorie || '')])).rows[0];
  if (!sec || !sec.available || !sec.validated) throw Object.assign(new Error("Cette offre n'est pas disponible."), { status: 409 });
  const pl = (await plans(pool)).find((x) => x.code === String(b.duree || ''));
  if (!pl) throw Object.assign(new Error('Choisissez une durée.'), { status: 400 });
  const g = grilleSecteur({ ...sec, monthly_price: sec.monthly_price === null ? null : Number(sec.monthly_price) }, [pl]);
  const d = g.durees[0] || null;
  const { rows } = await pool.query(`insert into master_signup_requests(name, contact_name, phone, city, email, sector_code, plan_code, monthly_price, amount)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [nom, s(b.responsable, 120), tel, s(b.ville, 80), mail, sec.code, pl.code, g.mensuel, d ? d.prix : null]);
  return { id: Number(rows[0].id), activite: sec.activity_label, categorie: sec.label, duree: pl.label, statut: g.statut, mensuel: g.mensuel, montant: d ? d.prix : null, remisePct: d ? d.remisePct : 0 };
}

// Tarif d'un client : son prix négocié s'il en a un, sinon le prix FIXE de son secteur, seulement si la grille est validée
function tarifAbonne(sub, sec, pl) {
  const custom = sub.custom_monthly_price ? Number(sub.custom_monthly_price) : null;
  let mensuel = custom, raison = null;
  if (!custom) {
    if (!sec) raison = "Choisissez le secteur d'activité du client sur sa fiche, ou fixez son prix mensuel.";
    else if (!sec.available) raison = 'Ce secteur est encore « Bientôt disponible ».';
    else if (sec.price_mode !== 'FIXE') raison = `Secteur ${sec.price_mode === 'DEVIS' ? 'sur devis' : 'à prix « à partir de »'} : fixez le prix mensuel de ce client sur sa fiche.`;
    else if (sec.monthly_price === null) raison = "Le prix de ce secteur n'est pas encore fixé.";
    else if (!sec.validated) raison = "La grille tarifaire de ce secteur n'est pas encore validée.";
    else mensuel = Number(sec.monthly_price);
  }
  return { mensuel, source: custom ? 'CLIENT' : (mensuel ? 'SECTEUR' : null), raison, durees: mensuel ? pl.map((p) => prix(mensuel, p)) : [] };
}
async function tarifDe(pool, sub) {
  const sec = sub.sector_code ? (await pool.query('select * from master_sectors where code=$1', [sub.sector_code])).rows[0] : null;
  if (sec && sec.monthly_price !== null) sec.monthly_price = Number(sec.monthly_price);
  return tarifAbonne(sub, sec, await plans(pool));
}

async function demarrerEssai(pool, id, deps = {}, now = Date.now()) {
  const s = (await pool.query('select * from master_subscribers where id=$1', [id])).rows[0];
  if (!s) throw Object.assign(new Error('Abonné introuvable.'), { status: 404 });
  if (s.trial_start) throw Object.assign(new Error("L'essai a déjà été accordé à ce client."), { status: 409 });
  const debut = today(now), fin = plusDays(debut, ESSAI_JOURS - 1);
  await pool.query("update master_subscribers set trial_start=$2, trial_end=$3, sub_status=case when sub_status in ('A_DEFINIR') then 'ESSAI' else sub_status end, updated_at=now() where id=$1 returning id", [id, debut, fin]);
  await evenement(pool, id, 'ESSAI_OUVERT', `${debut} → ${fin}`);
  await envoyerClient(pool, { ...s, trial_start: debut, trial_end: fin }, 'ESSAI_OUVERT', { debut, fin, plans: (await tarifDe(pool, s)).durees }, deps);
  return { debut, fin };
}

// Demande de paiement : jamais une activation. Montant toujours celui de la formule (jamais celui envoyé par le client).
async function nouveauPaiement(pool, id, { plan, method, reference, source = 'MASTER' }) {
  const sub = (await pool.query('select * from master_subscribers where id=$1', [id])).rows[0];
  if (!sub) throw Object.assign(new Error('Abonné introuvable.'), { status: 404 });
  const t = await tarifDe(pool, sub);
  if (!t.mensuel) throw Object.assign(new Error(t.raison), { status: 409 });
  const d = t.durees.find((x) => x.code === plan);
  if (!d) throw Object.assign(new Error('Durée inconnue.'), { status: 400 });
  const { rows } = await pool.query(`insert into master_sub_payments(subscriber_id, plan_code, months, sector_code, monthly_price, discount_pct, amount, currency, method, reference, source)
    values ($1,$2,$3,$4,$5,$6,$7,'GNF',$8,$9,$10) returning id`, [id, d.code, d.months, sub.sector_code || null, t.mensuel, d.remisePct, d.prix, method || null, reference || null, source]);
  await evenement(pool, id, 'PAIEMENT_EN_ATTENTE', `${d.label} · ${gnf(d.prix)}${d.remise ? ` (réduction ${d.remisePct} %)` : ''}${reference ? ' · réf. ' + reference : ''} (${source})`);
  return Number(rows[0].id);
}

// Confirmation (propriétaire aujourd'hui, prestataire demain) : prolonge la licence, numérote la facture, prévient le client et le propriétaire
async function confirmerPaiement(pool, payId, deps = {}, now = Date.now()) {
  const c = await pool.connect();
  let out;
  try {
    await c.query('begin');
    const pay = (await c.query('select * from master_sub_payments where id=$1 for update', [payId])).rows[0];
    if (!pay) throw Object.assign(new Error('Paiement introuvable.'), { status: 404 });
    if (pay.status !== 'EN_ATTENTE') throw Object.assign(new Error('Ce paiement est déjà traité.'), { status: 409 });
    const s = (await c.query('select * from master_subscribers where id=$1 for update', [pay.subscriber_id])).rows[0];
    const per = periode(s, pay.months, now);
    const no = 'SYL-FAC-' + String((await c.query("select nextval('master_invoice_seq') n")).rows[0].n).padStart(6, '0');
    await c.query("update master_sub_payments set status='CONFIRME', decided_at=now(), period_start=$2, period_end=$3, invoice_no=$4 where id=$1 returning id", [pay.id, per.debut, per.fin, no]);
    const reactive = ['SUSPENDU'].includes(s.sub_status);
    await c.query(`update master_subscribers set sub_end=$2, sub_start=coalesce(sub_start, $3), plan=$4, monthly_price=$5, sub_status='ACTIF', updated_at=now() where id=$1 returning id`,
      [s.id, per.fin, per.debut, pay.months + ' mois', Math.round(Number(pay.amount) / pay.months)]);
    await c.query('insert into master_sub_events(subscriber_id, kind, detail) values ($1,$2,$3)', [s.id, 'PAIEMENT_CONFIRME', `${gnf(pay.amount)} · ${pay.months} mois · ${per.debut} → ${per.fin} · facture ${no}${pay.reference ? ' · réf. ' + pay.reference : ''}`]);
    if (reactive) await c.query('insert into master_sub_events(subscriber_id, kind, detail) values ($1,$2,$3)', [s.id, 'REACTIVATION', 'après paiement confirmé']);
    await c.query('commit');
    out = { s, pay, per, no, reactive };
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  const { s, pay, per, no } = out;
  await envoyerClient(pool, s, 'PAIEMENT_CONFIRME', { montant: pay.amount, formule: pay.months + ' mois', reference: pay.reference, debut: per.debut, fin: per.fin, facture: no }, deps);
  if (deps.notify) await deps.notify('sub-pay-' + pay.id, `SYL MASTER — paiement confirmé — ${s.name}`,
    `Client : ${s.name}\nApplication : ${s.app_url}\nMontant : ${gnf(pay.amount)}\nForfait : ${pay.months} mois\nDate : ${today(now)}\nRéférence : ${pay.reference || '—'}\nFacture : ${no}\nValable jusqu'au ${per.fin}`).catch(() => {});
  return { facture: no, debut: per.debut, fin: per.fin };
}

async function refuserPaiement(pool, payId, motif) {
  const { rows } = await pool.query("update master_sub_payments set status='REFUSE', decided_at=now(), note=$2 where id=$1 and status='EN_ATTENTE' returning subscriber_id", [payId, motif || null]);
  if (!rows[0]) throw Object.assign(new Error('Paiement introuvable ou déjà traité.'), { status: 409 });
  await evenement(pool, rows[0].subscriber_id, 'PAIEMENT_REFUSE', motif || '');
}

async function changerStatut(pool, id, action, motif, deps = {}) {
  const s = (await pool.query('select * from master_subscribers where id=$1', [id])).rows[0];
  if (!s) throw Object.assign(new Error('Abonné introuvable.'), { status: 404 });
  const A = {
    suspendre: ["update master_subscribers set sub_status='SUSPENDU', updated_at=now() where id=$1 returning id", 'SUSPENSION', 'SUSPENSION'],
    revoquer: ["update master_subscribers set sub_status='REVOQUE', updated_at=now() where id=$1 returning id", 'REVOCATION', null],
    reactiver: ["update master_subscribers set sub_status=case when sub_end >= current_date then 'ACTIF' when trial_end >= current_date then 'ESSAI' else 'A_DEFINIR' end, updated_at=now() where id=$1 returning id", 'REACTIVATION', 'REACTIVATION'],
    arret: ['update master_subscribers set stop_requested_at=now(), stop_reason=$2, updated_at=now() where id=$1 and stop_requested_at is null returning id', 'ARRET_DEMANDE', 'ARRET_DEMANDE'],
    annuler_arret: ['update master_subscribers set stop_requested_at=null, stop_reason=null, updated_at=now() where id=$1 returning id', 'ARRET_ANNULE', null],
  }[action];
  if (!A) throw Object.assign(new Error('Action inconnue.'), { status: 400 });
  const r = await pool.query(A[0], action === 'arret' ? [id, motif || null] : [id]);
  if (!r.rowCount) throw Object.assign(new Error(action === 'arret' ? 'Un arrêt est déjà demandé.' : 'Rien à changer.'), { status: 409 });
  await evenement(pool, id, A[1], motif || '');
  if (A[2]) await envoyerClient(pool, s, A[2], { fin: ymd(s.sub_end) || ymd(s.trial_end) }, deps);
  if (deps.notify && ['arret'].includes(action)) await deps.notify('sub-stop-' + id, `SYL MASTER — demande d'arrêt — ${s.name}`, `${s.name} demande l'arrêt de son abonnement.${motif ? '\nMotif : ' + motif : ''}\nL'accès reste ouvert jusqu'à la fin de la période réglée.`).catch(() => {});
}

// Tâche automatique (serveur, même quand le propriétaire n'est pas connecté) : rappels sans doublon, alertes au propriétaire
async function runRappels(pool, deps = {}, now = Date.now()) {
  const subs = (await pool.query('select * from master_subscribers')).rows;
  let faits = 0;
  for (const s of subs) {
    for (const r of rappelsDus(s, now)) {
      const ins = await pool.query('insert into master_sub_reminders(subscriber_id, due_date, step) values ($1,$2,$3) on conflict do nothing returning step', [s.id, r.due, r.step]);
      if (!ins.rowCount) continue;
      faits++;
      if (r.kind !== 'DECISION') await envoyerClient(pool, s, r.kind, { fin: r.due, plans: (await tarifDe(pool, s)).durees }, deps);
      await evenement(pool, s.id, 'RAPPEL_' + r.step, 'échéance ' + r.due);
      if (deps.notify) await deps.notify('sub-rappel-' + s.id + '-' + r.step, `SYL MASTER — ${r.kind === 'DECISION' ? 'décision à prendre' : 'rappel ' + r.step} — ${s.name}`,
        r.kind === 'DECISION' ? `${s.name} : 3 mois d'impayés (échéance ${r.due}). Ouvrez sa fiche pour suspendre ou révoquer.` : `${s.name} : échéance le ${r.due} (${r.step}). Message préparé pour le client.`).catch(() => {});
    }
  }
  return { faits };
}

async function synthese(pool, now = Date.now()) {
  const subs = (await pool.query('select * from master_subscribers')).rows;
  const e = subs.map((s) => etat(s, now).code);
  const n = (c) => e.filter((x) => x === c).length;
  const q = async (sql) => (await pool.query(sql)).rows[0];
  const pay = await q(`select count(*) filter (where status='CONFIRME') as confirmes, count(*) filter (where status='EN_ATTENTE') as en_attente,
      coalesce(sum(amount) filter (where status='CONFIRME' and decided_at >= date_trunc('month', now())), 0) as recettes_mois,
      coalesce(sum(amount) filter (where status='CONFIRME'), 0) as recettes_total,
      count(*) filter (where status='CONFIRME' and period_start > (select min(p2.period_start) from master_sub_payments p2 where p2.subscriber_id=master_sub_payments.subscriber_id and p2.status='CONFIRME')) as renouvellements
    from master_sub_payments`);
  return { total: subs.length, essai: n('ESSAI'), actifs: n('ACTIF'), expires: n('TOLERANCE') + n('IMPAYE') + n('DECISION') + n('TERMINE'), retards: n('IMPAYE') + n('DECISION'),
    suspendus: n('SUSPENDU') + n('REVOQUE'), arrets: subs.filter((s) => s.stop_requested_at).length, aDefinir: n('A_DEFINIR'),
    paiementsConfirmes: Number(pay.confirmes), paiementsEnAttente: Number(pay.en_attente), recettesMois: Number(pay.recettes_mois), recettesTotal: Number(pay.recettes_total), renouvellements: Number(pay.renouvellements) };
}

// Montant en lettres (français), pour la facture
function enLettres(n) {
  n = Math.round(Number(n) || 0); if (n === 0) return 'zéro';
  const u = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
  const dz = ['', 'dix', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];
  const deux = (x) => { if (x < 17) return u[x]; if (x < 20) return 'dix-' + u[x - 10]; const d = Math.floor(x / 10), r = x % 10;
    if (d === 7 || d === 9) return dz[d] + (d === 7 && r === 1 ? ' et ' : '-') + deux(10 + r);
    return dz[d] + (r === 0 ? (d === 8 ? 's' : '') : r === 1 && d !== 8 ? ' et un' : '-' + u[r]); };
  const trois = (x) => { const c = Math.floor(x / 100), r = x % 100; const cs = c === 0 ? '' : c === 1 ? 'cent' : u[c] + ' cent' + (r === 0 ? 's' : ''); return [cs, r ? deux(r) : ''].filter(Boolean).join(' '); };
  const parts = []; const mds = Math.floor(n / 1e9), mns = Math.floor(n / 1e6) % 1000, mil = Math.floor(n / 1000) % 1000, rest = n % 1000;
  if (mds) parts.push(trois(mds) + ' milliard' + (mds > 1 ? 's' : ''));
  if (mns) parts.push(trois(mns) + ' million' + (mns > 1 ? 's' : ''));
  if (mil) parts.push(mil === 1 ? 'mille' : trois(mil).replace(/s$/, '') + ' mille');
  if (rest) parts.push(trois(rest));
  return parts.join(' ');
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dfr = (d) => (d ? d.split('-').reverse().join('/') : '—');
// Facture A4 imprimable, générée uniquement à partir d'un paiement confirmé
function factureHtml(f) {
  const montant = Number(f.amount);
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Facture ${esc(f.invoice_no)}</title>
<style>@page{size:A4;margin:16mm}body{font-family:system-ui,Segoe UI,Roboto,sans-serif;color:#16233A;margin:0;padding:24px;max-width:800px}
.h{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:4px solid #14612D;padding-bottom:12px}.h b{font-size:22px;color:#14612D}
table{width:100%;border-collapse:collapse;margin:18px 0}th,td{border:1px solid #D6E3DA;padding:9px;text-align:left}th{background:#EEF7F0}
.tot{font-size:18px;font-weight:700;color:#14612D}.paid{display:inline-block;background:#1E7B4B;color:#fff;font-weight:800;padding:4px 14px;border-radius:6px;letter-spacing:1px}
.m{color:#6B7A8F;font-size:13px}button{margin-top:18px;padding:10px 18px;background:#14612D;color:#fff;border:0;border-radius:8px;font-size:15px}@media print{button{display:none}}</style></head><body>
<div class="h"><div><b>Mokonzi MultiServices</b><div class="m">Applications SYL · Conakry, Guinée</div></div><div style="text-align:right"><b>FACTURE</b><div>N° ${esc(f.invoice_no)}</div><div class="m">Date : ${dfr(String(f.decided_at instanceof Date ? f.decided_at.toISOString() : f.decided_at).slice(0, 10))}</div></div></div>
<p><b>Client :</b> ${esc(f.name)}${f.city ? ' · ' + esc(f.city) : ''}${f.manager_name ? '<br><span class="m">Responsable : ' + esc(f.manager_name) + '</span>' : ''}</p>
<table><tr><th>Désignation</th><th>Période</th><th>Montant</th></tr><tr><td>Abonnement ${f.months} mois — application ${esc(String(f.app_url || '').replace(/^https:\/\//, '').replace(/\/$/, ''))}</td><td>${dfr(f.ps)} au ${dfr(f.pe)}</td><td>${gnf(f.discount_pct ? Number(f.monthly_price) * f.months : montant)}</td></tr>${f.discount_pct ? `<tr><td>Réduction ${f.months} mois (${f.discount_pct} %)</td><td></td><td>− ${gnf(Number(f.monthly_price) * f.months - montant)}</td></tr>` : ''}</table>
<p class="tot">Total : ${gnf(montant)}</p><p>Arrêtée à la somme de <b>${esc(enLettres(montant))} francs guinéens</b>.</p>
<p><span class="paid">PAYÉ</span> &nbsp; ${f.method ? 'Moyen : ' + esc(f.method) + ' · ' : ''}Référence : ${esc(f.reference || '—')}</p>
<button onclick="window.print()">Imprimer ou enregistrer en PDF</button></body></html>`;
}
module.exports = {
  demande, prix, grilleSecteur, catalogue, tarifAbonne, tarifDe, secteurs, enLettres, factureHtml, evenement, ESSAI_JOURS, TOLERANCE_JOURS, PLAFOND_JOURS, etat, periode, rappelsDus, message, envoyerClient, plans, demarrerEssai, nouveauPaiement, confirmerPaiement, refuserPaiement, changerStatut, runRappels, synthese, gnf, ymd, today, plusDays };
