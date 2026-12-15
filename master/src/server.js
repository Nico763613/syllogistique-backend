'use strict';
// SYLLOGISTIQUE MASTER — étape 1 : connexion propriétaire (mot de passe + code à 2 étapes) et journal d'audit.
const http = require('http');
const fs = require('fs');
const path = require('path');
const auth = require('./auth');
const lic = require('./license');
const { makePool, migrate } = require('./db');
const { notify: notifyExterne } = require('./notify');
const centre = require('./centre');
const fin = require('./finance');
const backups = require('./backups');
const { diagnose, signalType } = require('./diagnose');
const abonnes = require('./abonnes');
const sous = require('./souscriptions');
const { sendEmail } = require('./notify');

const UI_RAW = fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8');
// Identifiant de version de l'écran : permet à chaque téléphone de savoir qu'une mise à jour existe et de se mettre à jour seul.
const BUILD = require('crypto').createHash('sha1').update(UI_RAW).digest('hex').slice(0, 10);
const UI = UI_RAW.replace('__BUILD__', BUILD);
const OFFRES = fs.readFileSync(path.join(__dirname, 'offres.html'), 'utf8');
const escH = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const PROTOCOLE_HTML = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Protocole SYL-APP/1</title>
<style>body{font-family:system-ui,sans-serif;max-width:880px;margin:0 auto;padding:20px;color:#14284B;line-height:1.5}pre{white-space:pre-wrap;background:#F5F7FB;border:1px solid #DCE3EE;border-radius:10px;padding:16px;font-size:13.5px}</style></head>
<body><pre>${escH(fs.readFileSync(path.join(__dirname, 'protocole.md'), 'utf8'))}</pre></body></html>`;
const COOKIE = 'master_session';
const IDLE_MIN = 15; // déconnexion automatique après 15 minutes d'inactivité
const MASTER_URL = (process.env.RENDER_EXTERNAL_URL || 'https://syllogistique-master.onrender.com').replace(/\/$/, '');
const PUB = {};
for (const f of ['manifest.json', 'sw.js', 'icon-192.png', 'icon-512.png', 'icon-180.png', 'icon-512-maskable.png', 'logo-syl.png', 'master.webp', 'master-sm.webp', 'proprietaire.jpg']) PUB['/' + f] = fs.readFileSync(path.join(__dirname, 'public', f));
const PUB_TYPE = { '.json': 'application/manifest+json', '.js': 'application/javascript; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
const MAX_FAILS = 5, LOCK_MIN = 15;

function createApp(pool, cfg) {
  // Toute alerte au propriétaire passe par le centre de notifications (une ligne par événement réel), puis par ntfy / e-mail s'ils sont configurés.
  const notify = centre.centreNotifications(pool, cfg.notifyFn || notifyExterne);
  const secret = cfg.sessionSecret;
  const secure = !cfg.insecureCookies;
  const tries = new Map(); // limitation par adresse IP
  const v1tries = new Map();
  const rtries = new Map(); // tentatives de réinitialisation : 5 par 15 minutes
  function resetLimited(req) { const k = ip(req), now = Date.now(); const e = rtries.get(k) || { n: 0, t: now }; if (now - e.t > 15 * 60000) { e.n = 0; e.t = now; } e.n++; rtries.set(k, e); return e.n > 5; }
  let keysP = null; const keys = () => (keysP = keysP || lic.loadKeys(pool, secret));

  const ip = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const audit = (adminId, action, detail, req) =>
    pool.query('insert into master_audit_log(admin_id, action, detail, ip) values ($1,$2,$3,$4) returning id', [adminId || null, action, detail || null, req ? ip(req) : null]).catch(() => {});

  function tooMany(req) {
    const k = ip(req), now = Date.now(); const e = tries.get(k) || { n: 0, t: now };
    if (now - e.t > 15 * 60000) { e.n = 0; e.t = now; }
    e.n++; tries.set(k, e);
    return e.n > 20;
  }
  function send(res, code, body, extra = {}) {
    const isJson = typeof body === 'object' && !Buffer.isBuffer(body);
    res.writeHead(code, {
      'content-type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; worker-src 'self'; manifest-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'",
      ...(secure ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
      ...extra,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  }
  function sendFile(res, name, buf) {
    const ext = path.extname(name);
    res.writeHead(200, { 'content-type': PUB_TYPE[ext], 'cache-control': (ext === '.png' || ext === '.webp') ? 'public, max-age=86400' : 'no-cache', 'x-content-type-options': 'nosniff', ...(name === '/sw.js' ? { 'service-worker-allowed': '/' } : {}) });
    res.end(buf);
  }
  function sendCsv(res, name, rows) {
    const cell = (v) => { let t = v === null || v === undefined ? '' : String(v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
    const out = '\ufeff' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(out);
  }
  const cookie = (val, maxAge) => `${COOKIE}=${val}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const readBody = (req, max = 20000) => new Promise((ok, ko) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > max) { ko(new Error('trop gros')); req.destroy(); } }); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { ko(e); } }); });
  function session(req) {
    const m = /(?:^|;\s*)master_session=([^;]+)/.exec(req.headers.cookie || '');
    return m ? auth.readSession(m[1], secret) : null;
  }
  const startSession = (res, p, minutes) => cookie(auth.signSession({ ...p, exp: Date.now() + minutes * 60000 }, secret), minutes * 60);


  // Téléphone de confiance (30 jours) : remplace seulement le code à 6 chiffres, jamais le mot de passe.
  // Signé avec une clé distincte et sans « stage » : ne peut pas servir de session. Annulé si le mot de passe ou le code 2FA change.
  const TRUST_DAYS = 30;
  const pwMark = (a) => auth.hashCode(a.password_hash + '|' + a.totp_secret).slice(0, 24);
  const trustCookie = (a) => `master_trust=${auth.signSession({ aid: a.id, pw: pwMark(a), exp: Date.now() + TRUST_DAYS * 864e5 }, secret + ':trust')}; HttpOnly; SameSite=Strict; Path=/api/login; Max-Age=${TRUST_DAYS * 86400}${secure ? '; Secure' : ''}`;
  const trusted = (req, a) => {
    const m = /(?:^|;\s*)master_trust=([^;]+)/.exec(req.headers.cookie || '');
    const t = m && auth.readSession(m[1], secret + ':trust');
    return !!t && t.aid === a.id && t.pw === pwMark(a);
  };

  // ---------- API appelée par les installations clientes (sans cookie) ----------
  function v1Limited(req) {
    const k = ip(req), now = Date.now(); const e = v1tries.get(k) || { n: 0, t: now };
    if (now - e.t > 60000) { e.n = 0; e.t = now; } e.n++; v1tries.set(k, e); return e.n > 60;
  }
  const dtries = new Map(); let dday = { d: '', n: 0 };
  function demandeLimited(req) {
    const k = ip(req), now = Date.now(); const e = dtries.get(k) || { n: 0, t: now };
    if (now - e.t > 3600000) { e.n = 0; e.t = now; } e.n++; dtries.set(k, e);
    const d = new Date(now).toISOString().slice(0, 10); if (dday.d !== d) dday = { d, n: 0 }; dday.n++;
    return e.n > 5 || dday.n > 200;
  }
  async function licenseToken(l, c) {
    const { privateKey } = await keys();
    const st = lic.effectiveStatus(l);
    return lic.signToken({ lid: Number(l.id), cid: Number(c.id), status: st, plan: l.plan, maxDevices: l.max_devices, modules: String(l.modules || '').split(',').filter(Boolean), paid: l.payment_confirmed !== false, permanent: l.permanent, expiresAt: l.expires_at || null,
      iid: l.instance_id, brand: { name: c.name, logoUrl: (l.payment_confirmed !== false && c.logo_url) || null, color: c.brand_color || null }, iat: Date.now(), exp: Date.now() + 24 * 3600 * 1000 }, privateKey);
  }
  const readRaw = (req, max = 2e6) => new Promise((ok, ko) => { let d = ''; req.setEncoding('utf8'); req.on('data', (c) => { d += c; if (d.length > max) { ko(new Error('trop gros')); req.destroy(); } }); req.on('end', () => ok(d)); req.on('error', ko); });
  // Protocole commun SYL-APP/1 : les applications branchées signent chaque requête (voir docs/PROTOCOLE_SYL_APP.md).
  async function handleApp(req, res, p) {
    if (req.method !== 'POST') return send(res, 404, { error: 'Introuvable' });
    if (v1Limited(req)) return send(res, 429, { error: 'Trop de requêtes.' });
    let raw; try { raw = await readRaw(req); } catch (e) { return send(res, 413, { error: 'Requête trop grosse.' }); }
    const v = await centre.verifier(pool, cfg.linkSecret, req.headers, raw);
    if (v.error) { if (v.status === 401) await audit(null, 'APP_REQUETE_REFUSEE', String(req.headers['x-syl-app'] || '?').slice(0, 40) + ' · ' + v.error, req); return send(res, v.status, { error: v.error }); }
    let b; try { b = raw ? JSON.parse(raw) : {}; } catch (e) { return send(res, 400, { error: 'Contenu illisible.' }); }
    if (v.app.status === 'EN_ATTENTE') {
      // Premier échange signé réussi : l'application est réellement branchée.
      await pool.query("update master_apps set status='ACTIVE', updated_at=now() where code=$1 and status='EN_ATTENTE'", [v.app.code]);
      await audit(null, 'APP_BRANCHEE', v.app.code, req);
      await notify('app-branchee-' + v.app.code, `Application branchée — ${v.app.name}`, `${v.app.name} vient de se connecter au Master pour la première fois.`, { niveau: 'info', ecran: 'applications' });
    }
    if (p === '/v1/app/sync') return send(res, 200, await centre.synchroniser(pool, v.app, b, notify));
    if (p === '/v1/app/licence') { const r = await centre.licence(pool, v.app, b); return send(res, r.status, r.body); }
    if (p === '/v1/app/evenement') { const r = await centre.evenement(pool, v.app, b, notify); return send(res, r.status, r.body); }
    return send(res, 404, { error: 'Introuvable' });
  }
  async function handleV1(req, res, p) {
    if (p.startsWith('/v1/app/')) return handleApp(req, res, p);
    if (req.method === 'GET' && p === '/v1/public-key') return send(res, 200, { publicKey: (await keys()).publicPem });
    // Catalogue public pour les prospects : seuls les secteurs dont le propriétaire a VALIDÉ les prix ; les autres n'apparaissent pas, sauf « Bientôt disponible »
    if (req.method === 'GET' && p === '/v1/catalogue') {
      if (v1Limited(req)) return send(res, 429, { error: 'Trop de requêtes.' });
      const c = await sous.catalogue(pool);
      const activites = c.activites.map((a) => ({ code: a.code, libelle: a.libelle, categories: a.categories.filter((x) => !x.disponible || x.valide).map((x) => ({ code: x.code, libelle: x.libelle, description: x.description, statut: x.statut, disponible: x.disponible,
        mensuel: x.disponible && x.mode !== 'DEVIS' ? x.mensuel : null, durees: x.durees.map((d) => ({ code: d.code, libelle: d.label, mois: d.months, reductionPct: d.remisePct, prixSansReduction: d.base, prix: d.prix })) })) })).filter((a) => a.categories.length);
      return send(res, 200, { devise: 'GNF', durees: c.durees.map((d) => ({ code: d.code, libelle: d.label, mois: d.months, reductionPct: d.discount_pct })), activites }, { 'access-control-allow-origin': '*' });
    }
    if (req.method !== 'POST') return send(res, 404, { error: 'Introuvable' });
    if (v1Limited(req)) return send(res, 429, { error: 'Trop de requêtes.' });
    const b = await readBody(req);
    // Demande d'inscription depuis la page des offres : limitée, sans compte, sans activation ; le propriétaire est prévenu
    if (p === '/v1/demande') {
      if (demandeLimited(req)) return send(res, 429, { error: 'Trop de demandes. Réessayez plus tard ou appelez-nous.' });
      if (b.site) return send(res, 200, { ok: true }); // piège à robots
      try {
        const r = await sous.demande(pool, b);
        notify('demande-' + r.id, 'SYL MASTER — nouvelle demande d’inscription', `${String(b.nom).slice(0, 120)} (${String(b.telephone).slice(0, 40)})\nOffre : ${r.activite} · ${r.categorie}\nDurée : ${r.duree}\nMontant affiché : ${r.montant ? sous.gnf(r.montant) : r.statut}\nOuvrez « Tarifs et paiements des abonnés » dans le Master.`).catch(() => {});
        return send(res, 200, { ok: true, ...r });
      } catch (e) { return send(res, e.status || 500, { error: e.status ? e.message : 'Erreur serveur.' }); }
    }
    // Inscription automatique d'un nouvel abonné (formulaire en ligne ou paiement confirmé), protégée par MASTER_SIGNUP_KEY
    if (p === '/v1/abonnes/inscription') {
      if (!cfg.signupKey) return send(res, 503, { error: 'Inscription automatique non activée.' });
      if (!lic.safeEqual(String(req.headers['x-inscription-key'] || ''), cfg.signupKey)) { await audit(null, 'ABONNE_INSCRIPTION_REFUSEE', 'clé invalide', req); return send(res, 401, { error: 'Clé refusée.' }); }
      const f = abonnes.cleanSignup(b); if (f.error) return send(res, 400, { error: f.error });
      const { rows } = await pool.query(`insert into master_subscribers(slug, name, business_type, city, app_url, shop_url, db_url, db_public_key, plan, sub_status, sub_start, manager_name, manager_phone, source, sector_code, preferred_plan)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,current_date,$11,$12,$13,(select code from master_sectors where code=$14),(select code from master_plans where code=$15)) on conflict (slug) do nothing returning id`,
        [f.slug, f.name, f.business_type, f.city, f.app_url, f.shop_url, f.db_url, f.db_public_key, f.plan, f.sub_status, f.manager_name, f.manager_phone, f.source, f.categorie, f.duree]);
      if (!rows[0]) return send(res, 409, { error: 'Cet abonné existe déjà.' });
      await audit(null, 'ABONNE_INSCRIT', f.name + ' (' + f.source + ')', req);
      await sous.demarrerEssai(pool, Number(rows[0].id), { notify, send: (to, sub, txt) => sendEmail(to, sub, txt) }).catch(() => {});
      notify('abonne-' + f.slug, 'SYL MASTER — nouvel abonné', f.name + (f.source === 'PAIEMENT' ? ' dit avoir payé en ligne : vérifiez le paiement avant de l’enregistrer.' : ' s\'est inscrit en ligne.') + '\nOuvrez Mes abonnés pour terminer le raccordement.').catch(() => {});
      return send(res, 200, { id: Number(rows[0].id), slug: f.slug, raccordement: abonnes.installSql(f.slug, cfg.linkSecret) });
    }
    if (p === '/v1/activate') {
      const instanceId = String(b.instanceId || '').slice(0, 100);
      if (instanceId.length < 8 || !b.code) return send(res, 400, { error: 'Code ou identifiant d\'installation manquant.' });
      const { rows } = await pool.query('select l.*, c.name as cname from master_licenses l join master_clients c on c.id=l.client_id where l.code_hash=$1', [lic.hashActivation(b.code)]);
      const l = rows[0];
      if (!l) { await audit(null, 'ACTIVATION_REFUSEE', 'code inconnu', req); return send(res, 404, { error: 'Code d\'activation invalide.' }); }
      if (l.status === 'REVOKED' || l.status === 'SUSPENDED') return send(res, 403, { error: 'Cette licence n\'est pas active. Contactez votre fournisseur.' });
      if (lic.effectiveStatus({ ...l, status: 'ACTIVE' }) === 'EXPIRED') return send(res, 403, { error: 'Cette licence a expiré.' });
      if (l.status === 'ACTIVE' && l.instance_id !== instanceId) { await audit(null, 'ACTIVATION_REFUSEE', 'code déjà utilisé (licence ' + l.id + ')', req); return send(res, 409, { error: 'Ce code a déjà été utilisé sur une autre installation.' }); }
      let instanceKey = null;
      if (l.status === 'PENDING') {
        instanceKey = lic.newInstanceKey();
        await pool.query("update master_licenses set status='ACTIVE', instance_id=$2, instance_url=$3, instance_key_hash=$4, app_version=$5, activated_at=now(), last_check_at=now(), last_check_ip=$6 where id=$1 returning id",
          [l.id, instanceId, String(b.instanceUrl || '').slice(0, 200) || null, lic.hashKey(instanceKey), String(b.appVersion || '').slice(0, 30) || null, ip(req)]);
        await audit(null, 'LICENCE_ACTIVEE', `client ${l.cname} · licence ${l.id}`, req);
      } else return send(res, 409, { error: 'Ce code a déjà été utilisé. Si la réponse a été perdue, demandez un nouveau code à votre fournisseur.' });
      const fresh = (await pool.query('select l.*, c.id as cid from master_licenses l join master_clients c on c.id=l.client_id where l.id=$1', [l.id])).rows[0];
      const c = (await pool.query('select * from master_clients where id=$1', [l.client_id])).rows[0];
      return send(res, 200, { licenseId: Number(l.id), instanceKey, token: await licenseToken(fresh, c), publicKey: (await keys()).publicPem });
    }
    if (p === '/v1/check') {
      const { rows } = await pool.query('select * from master_licenses where id=$1', [Number(b.licenseId) || 0]);
      const l = rows[0];
      if (!l || !l.instance_key_hash || !lic.safeEqual(lic.hashKey(b.instanceKey || ''), l.instance_key_hash) || l.instance_id !== String(b.instanceId || '')) return send(res, 401, { error: 'Licence non reconnue.' });
      await pool.query('update master_licenses set last_check_at=now(), last_check_ip=$2, app_version=coalesce($3, app_version) where id=$1 returning id', [l.id, ip(req), String(b.appVersion || '').slice(0, 30) || null]);
      const alerts = [];
      // appareils remontés par l'installation (facultatif) : liste enregistrée, ordres de blocage / déconnexion renvoyés
      if (Array.isArray(b.devices)) {
        for (const d of b.devices.slice(0, 500)) {
          const did = String(d && d.id || '').slice(0, 100); if (!did) continue;
          await pool.query(`insert into master_devices(license_id, device_id, name, last_seen_at) values ($1,$2,$3,$4)
            on conflict (license_id, device_id) do update set name=excluded.name, last_seen_at=excluded.last_seen_at, disconnect_requested=false returning id`,
          [l.id, did, String(d.name || '').slice(0, 120) || null, d.lastSeenAt && !isNaN(new Date(d.lastSeenAt)) ? new Date(d.lastSeenAt).toISOString() : new Date().toISOString()]);
        }
      }
      // signalements remontés (utilisateurs + erreurs serveur) : enregistrés une seule fois, le statut reste géré ici
      if (Array.isArray(b.reports)) {
        for (const r of b.reports.slice(0, 100)) {
          const rid = String(r && r.id || '').slice(0, 100); if (!rid) continue;
          const t = (x, n) => (x === undefined || x === null || x === '' ? null : String(x).slice(0, n));
          const ins = await pool.query(`insert into master_reports(license_id, remote_id, user_name, role, screen, message, context, reported_at) values ($1,$2,$3,$4,$5,$6,$7,$8)
            on conflict (license_id, remote_id) do nothing returning id`,
          [l.id, rid, t(r.userName, 120), t(r.role, 40), t(r.screen, 160), t(r.message, 600), t(r.context, 900), r.createdAt && !isNaN(new Date(r.createdAt)) ? new Date(r.createdAt).toISOString() : new Date().toISOString()]);
          if (ins.rowCount) alerts.push({ kind: r.role === 'SYSTEM' ? 'erreur' : 'signalement', text: t(r.message, 200), type: signalType({ role: r.role, message: r.message, screen: r.screen, context: r.context }), who: t(r.userName, 80), role: t(r.role, 40) });
        }
      }
      if (Array.isArray(b.mails)) {
        for (const m of b.mails.slice(0, 100)) {
          const mid = String(m && m.id || '').slice(0, 100); if (!mid) continue;
          const t = (x, n) => (x === undefined || x === null || x === '' ? null : String(x).slice(0, n));
          const stt = ['SENT', 'FAILED', 'SIMULATED'].includes(m.status) ? m.status : 'FAILED';
          const ins = await pool.query(`insert into master_mails(license_id, remote_id, at, recipient, subject, status, error, message) values ($1,$2,$3,$4,$5,$6,$7,$8)
            on conflict (license_id, remote_id) do nothing returning id`,
          [l.id, mid, m.at && !isNaN(new Date(m.at)) ? new Date(m.at).toISOString() : new Date().toISOString(), t(m.recipient, 160), t(m.subject, 200), stt, t(m.error, 40), t(m.message, 400)]);
          if (ins.rowCount && stt === 'FAILED') alerts.push({ kind: 'envoi', text: (t(m.subject, 80) || 'e-mail') + ' — ' + (t(m.error, 40) || '') });
        }
      }
      if (alerts.length) {
        const cn = (await pool.query('select name from master_clients where id=$1', [l.client_id])).rows[0];
        const nom = cn ? cn.name : 'client';
        // une notification par nature de problème : on voit tout de suite « Mot de passe » ou « Panne de téléphone », qui, et chez quel client
        const groups = new Map();
        for (const x of alerts) { const k = x.kind === 'envoi' ? 'E-mail en échec' : x.type; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
        for (const [type, list] of groups) {
          const lignes = list.slice(0, 5).map((x) => '- ' + (x.who ? x.who + (x.role ? ' (' + x.role + ')' : '') + ' : ' : '') + (x.text || '')).join('\n');
          notify('client-' + l.id + '-' + type, 'SYL MASTER — ' + type + ' — ' + nom + (list.length === 1 && list[0].who ? ' — ' + list[0].who : (list.length > 1 ? ' (' + list.length + ')' : '')), 'Client : ' + nom + '\nNature : ' + type + '\n' + lignes + '\n\nOuvrez la console Master (Signalements) pour le détail.').catch(() => {});
        }
      }
      const dv = (await pool.query('select device_id, blocked, disconnect_requested from master_devices where license_id=$1', [l.id])).rows;
      const c = (await pool.query('select * from master_clients where id=$1', [l.client_id])).rows[0];
      const out = { status: lic.effectiveStatus(l), token: await licenseToken(l, c), blockedDevices: dv.filter((d) => d.blocked).map((d) => d.device_id), disconnectDevices: dv.filter((d) => d.disconnect_requested).map((d) => d.device_id) };
      await pool.query('update master_devices set disconnect_requested=false where license_id=$1 and disconnect_requested returning id', [l.id]);
      return send(res, 200, out);
    }
    return send(res, 404, { error: 'Introuvable' });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x'); const p = url.pathname;
    if (req.method === 'GET' && p === '/health') return send(res, 200, { ok: true });
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return send(res, 200, UI);
    if (req.method === 'GET' && (p === '/offres' || p === '/offres/')) return send(res, 200, OFFRES);
    if (req.method === 'GET' && PUB[p]) return sendFile(res, p, PUB[p]);
    const lm = req.method === 'GET' && /^\/logo\/(\d+)\.png$/.exec(p);
    if (lm) {
      const lr = (await pool.query('select data from master_client_logos where client_id=$1', [Number(lm[1])])).rows[0];
      const mm = lr && /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(lr.data);
      if (!mm) return send(res, 404, { error: 'Introuvable' });
      res.writeHead(200, { 'content-type': mm[1], 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'cross-origin' });
      return res.end(Buffer.from(mm[2], 'base64'));
    }
    if (req.method === 'GET' && p === '/api/version') return send(res, 200, { build: BUILD }, { 'cache-control': 'no-store' });
    if (p.startsWith('/v1/')) return handleV1(req, res, p);
    if (!p.startsWith('/api/')) return send(res, 404, { error: 'Introuvable' });

    // Protection contre les requêtes venues d'un autre site
    if (req.method !== 'GET') {
      const o = req.headers.origin;
      if (req.headers['x-requested-with'] !== 'master' || (o && new URL(o).host !== req.headers.host)) return send(res, 403, { error: 'Requête refusée.' });
    }
    const s = session(req);
    const body = req.method === 'POST' ? await readBody(req, /\/logo$/.test(p) ? 300000 : 20000) : {};

    if (req.method === 'POST' && p === '/api/login') {
      if (tooMany(req)) return send(res, 429, { error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
      const email = String(body.email || '').trim().toLowerCase();
      const { rows } = await pool.query('select * from master_admins where email=$1', [email]);
      const a = rows[0];
      if (a && a.locked_until && new Date(a.locked_until) > new Date()) { await audit(a.id, 'LOGIN_BLOQUE', 'compte verrouillé', req); return send(res, 423, { error: 'Compte verrouillé 15 minutes après trop d\'erreurs.' }); }
      if (!a || !auth.verifyPassword(String(body.password || ''), a.password_hash)) {
        if (a) {
          const fails = a.failed_logins + 1;
          await pool.query('update master_admins set failed_logins=$2, locked_until=$3 where id=$1 returning id', [a.id, fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MIN * 60000) : null]);
        } else { auth.verifyPassword('x', 'scrypt$00$00'); }
        await audit(a && a.id, 'LOGIN_ECHEC', email, req);
        return send(res, 401, { error: 'Identifiants incorrects.' });
      }
      await pool.query('update master_admins set failed_logins=0, locked_until=null where id=$1 returning id', [a.id]);
      if (a.totp_enabled && trusted(req, a)) {
        await audit(a.id, 'LOGIN_OK', 'téléphone de confiance', req);
        return send(res, 200, { next: 'ok' }, { 'set-cookie': startSession(res, { aid: a.id, stage: 'ok' }, IDLE_MIN) });
      }
      const stage = a.totp_enabled ? 'code' : 'enroll';
      return send(res, 200, { next: stage }, { 'set-cookie': startSession(res, { aid: a.id, stage }, 10) });
    }

    if (req.method === 'POST' && p === '/api/login/code') {
      if (!s || s.stage !== 'code') return send(res, 401, { error: 'Reconnectez-vous.' });
      if (tooMany(req)) return send(res, 429, { error: 'Trop de tentatives.' });
      const { rows } = await pool.query('select * from master_admins where id=$1', [s.aid]); const a = rows[0];
      const code = String(body.code || '').trim();
      let ok = a && a.totp_secret && auth.verifyTotp(a.totp_secret, code);
      if (!ok && a && /^[0-9A-Fa-f]{5}-[0-9A-Fa-f]{5}$/.test(code)) {
        const r = await pool.query('update master_recovery_codes set used_at=now() where id=(select id from master_recovery_codes where admin_id=$1 and code_hash=$2 and used_at is null limit 1) returning id', [a.id, auth.hashCode(code)]);
        ok = r.rows.length > 0; if (ok) await audit(a.id, 'CODE_SECOURS_UTILISE', null, req);
      }
      if (!ok) { await audit(a && a.id, 'CODE2_ECHEC', null, req); return send(res, 401, { error: 'Code incorrect.' }); }
      await pool.query('update master_admins set last_login_at=now() where id=$1 returning id', [a.id]);
      await audit(a.id, 'LOGIN_OK', null, req);
      const session2 = startSession(res, { aid: a.id, stage: 'ok' }, IDLE_MIN);
      if (body.trust === true) await audit(a.id, 'TELEPHONE_DE_CONFIANCE', '30 jours', req);
      return send(res, 200, { ok: true }, { 'set-cookie': body.trust === true ? [session2, trustCookie(a)] : session2 });
    }

    if (req.method === 'GET' && p === '/api/2fa/setup') {
      if (!s || s.stage !== 'enroll') return send(res, 401, { error: 'Reconnectez-vous.' });
      const { rows } = await pool.query('select * from master_admins where id=$1', [s.aid]); const a = rows[0];
      let sec = a.totp_secret;
      if (!sec) { sec = auth.newTotpSecret(); await pool.query('update master_admins set totp_secret=$2 where id=$1 returning id', [a.id, sec]); }
      return send(res, 200, { secret: sec, uri: auth.otpauthUri(a.email, sec) });
    }
    if (req.method === 'POST' && p === '/api/2fa/confirm') {
      if (!s || s.stage !== 'enroll') return send(res, 401, { error: 'Reconnectez-vous.' });
      const { rows } = await pool.query('select * from master_admins where id=$1', [s.aid]); const a = rows[0];
      if (!a.totp_secret || !auth.verifyTotp(a.totp_secret, body.code)) return send(res, 401, { error: 'Code incorrect. Vérifiez l\'heure de votre téléphone.' });
      const codes = auth.newRecoveryCodes();
      await pool.query('update master_admins set totp_enabled=true, last_login_at=now() where id=$1 returning id', [a.id]);
      await pool.query('delete from master_recovery_codes where admin_id=$1 returning id', [a.id]);
      for (const c of codes) await pool.query('insert into master_recovery_codes(admin_id, code_hash) values ($1,$2) returning id', [a.id, auth.hashCode(c)]);
      await audit(a.id, '2FA_ACTIVE', null, req);
      return send(res, 200, { codes }, { 'set-cookie': startSession(res, { aid: a.id, stage: 'ok' }, IDLE_MIN) });
    }

    // ---- espace connecté ----
    if (!s || s.stage !== 'ok') return send(res, 401, { error: 'Non connecté.' });
    res.setHeader('set-cookie', startSession(res, { aid: s.aid, stage: 'ok' }, IDLE_MIN)); // session glissante : 15 min d'inactivité
    if (req.method === 'GET' && p === '/api/me') {
      const { rows } = await pool.query('select email, last_login_at from master_admins where id=$1', [s.aid]);
      return rows[0] ? send(res, 200, rows[0]) : send(res, 401, { error: 'Non connecté.' });
    }
    if (req.method === 'POST' && p === '/api/logout') { await audit(s.aid, 'LOGOUT', null, req); return send(res, 200, { ok: true }, { 'set-cookie': cookie('', 0) }); }
    if (req.method === 'POST' && p === '/api/password') {
      const { rows } = await pool.query('select * from master_admins where id=$1', [s.aid]); const a = rows[0];
      if (!auth.verifyPassword(String(body.current || ''), a.password_hash)) return send(res, 401, { error: 'Mot de passe actuel incorrect.' });
      const prob = auth.passwordProblem(body.next); if (prob) return send(res, 400, { error: prob });
      await pool.query('update master_admins set password_hash=$2 where id=$1 returning id', [a.id, auth.hashPassword(body.next)]);
      await audit(a.id, 'MOT_DE_PASSE_CHANGE', null, req);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/audit') {
      const { rows } = await pool.query('select l.id, l.at, l.action, l.detail, l.ip, a.email from master_audit_log l left join master_admins a on a.id=l.admin_id order by l.id desc limit 50');
      return send(res, 200, rows);
    }

    // ---------- liaison BRAKA ÉLECTRONIQUE MOBILE (appels de serveur à serveur, clé secrète) ----------
    if (p.startsWith('/api/baraka/')) {
      const base = String(process.env.BARAKA_URL || '').replace(/\/$/, ''), key = process.env.BARAKA_LINK_KEY || '';
      if (!base || !key) return send(res, 503, { error: 'La liaison BRAKA n\'est pas configurée (BARAKA_URL / BARAKA_LINK_KEY).' });
      const bk = async (method, sub) => {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 55000); // réveil possible de l'hébergement gratuit
        try {
          const r = await fetch(base + '/api/link' + sub, { method, headers: { 'x-link-key': key, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined, signal: ctl.signal });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) return { err: j.error || ('BRAKA a répondu ' + r.status) };
          return { j };
        } catch (e) { return { err: e.name === 'AbortError' ? 'BRAKA met trop de temps à répondre (réveil en cours). Réessayez dans une minute.' : 'BRAKA est injoignable pour le moment.' }; } finally { clearTimeout(t); }
      };
      const out = (r) => (r.err ? send(res, 502, { error: r.err }) : send(res, 200, r.j));
      const sub = p.slice('/api/baraka'.length);
      if (req.method === 'GET' && sub === '/summary') return out(await bk('GET', '/summary'));
      if (req.method === 'GET' && sub === '/users') return out(await bk('GET', '/users'));
      if (req.method === 'GET' && sub === '/activity') return out(await bk('GET', '/activity'));
      if (req.method === 'GET' && sub === '/health') return out(await bk('GET', '/health'));
      const m = /^\/users\/([0-9a-f-]{36})\/(unlock|block|reset-password)$/.exec(sub);
      if (req.method === 'POST' && m) {
        const r = await bk('POST', sub);
        await audit(s.aid, m[2] === 'unlock' ? 'BARAKA_DEBLOCAGE' : m[2] === 'block' ? 'BARAKA_BLOCAGE' : 'BARAKA_NOUVEAU_MDP', r.err ? 'échec : ' + r.err : (r.j && r.j.nom) || m[1], req);
        return out(r);
      }
      return send(res, 404, { error: 'Introuvable' });
    }

    // ---------- finance : échéancier et paiements (Phase 1) ----------
    let fm;
    if (req.method === 'GET' && p === '/api/finance/schedule') {
      const { rows } = await pool.query(`select p.id, p.license_id, p.due_date::text as due, p.amount, p.status, p.paid_at, p.method, p.reference,
          l.currency, l.pay_frequency, l.tolerance_days, c.id as client_id, c.name as cname,
          (select string_agg(r.step, ',' order by r.sent_at) from master_reminders r where r.payment_id=p.id) as rappels
        from master_payments p join master_licenses l on l.id=p.license_id join master_clients c on c.id=l.client_id
        where p.status='DUE' or p.paid_at > now() - interval '90 days' order by p.due_date, p.id limit 500`);
      const items = rows.map((r) => ({ ...r, amount: Number(r.amount), jours: fin.daysTo(r.due), etat: r.status === 'PAID' ? 'paye' : fin.etat(r.due, r.tolerance_days) }));
      const mois = new Date().toISOString().slice(0, 7);
      const sum = (f) => items.filter(f).reduce((a, x) => a + x.amount, 0);
      const cur = [...new Set(items.map((x) => x.currency))];
      const ct = (await pool.query(`select l.id as license_id, c.name as cname, l.contract_months, l.contract_start::text as contract_start, l.expires_at, l.permanent, l.status
          from master_licenses l join master_clients c on c.id=l.client_id where l.contract_months > 0 and l.status <> 'REVOKED' order by l.expires_at`)).rows;
      return send(res, 200, { contrats: ct, items, devises: cur,
        totaux: { recu_mois: sum((x) => x.status === 'PAID' && x.paid_at && new Date(x.paid_at).toISOString().slice(0, 7) === mois), attendu: sum((x) => x.status === 'DUE'), en_retard: sum((x) => x.status === 'DUE' && x.jours < 0),
          nb_retard: items.filter((x) => x.status === 'DUE' && x.jours < 0).length, nb_tolerance: items.filter((x) => x.etat === 'tolerance').length, nb_hors_tolerance: items.filter((x) => x.etat === 'hors_tolerance').length },
        mixte: cur.length > 1 });
    }
    if (req.method === 'POST' && (fm = /^\/api\/licenses\/(\d+)\/billing$/.exec(p))) {
      const l = (await pool.query('select l.*, c.name as cname from master_licenses l join master_clients c on c.id=l.client_id where l.id=$1', [Number(fm[1])])).rows[0];
      if (!l) return send(res, 404, { error: 'Licence introuvable.' });
      const freq = String(body.frequency || ''); const amount = Math.round(Number(body.amount)); const cur = String(body.currency || 'GNF').toUpperCase(); const tol = Math.round(Number(body.toleranceDays ?? 15));
      if (!fin.FREQ[freq]) return send(res, 400, { error: 'Choisissez la fréquence : mensuel, semestriel ou annuel.' });
      if (!Number.isFinite(amount) || amount <= 0) return send(res, 400, { error: 'Saisissez le montant de chaque échéance.' });
      if (!fin.CURRENCIES.includes(cur)) return send(res, 400, { error: 'Devise non prise en charge.' });
      if (!Number.isFinite(tol) || tol < 0 || tol > 180) return send(res, 400, { error: 'La période de tolérance doit être comprise entre 0 et 180 jours.' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.firstDue || '')) || isNaN(Date.parse(body.firstDue))) return send(res, 400, { error: 'Choisissez la date de la première échéance.' });
      const cm = Math.round(Number(body.contractMonths || 0)); const cs = body.contractStart ? String(body.contractStart) : fin.ymd(new Date());
      if (!Number.isFinite(cm) || cm < 0 || cm > 60) return send(res, 400, { error: 'La durée du contrat doit être comprise entre 0 et 60 mois.' });
      if (cm > 0 && (!/^\d{4}-\d{2}-\d{2}$/.test(cs) || isNaN(Date.parse(cs)))) return send(res, 400, { error: 'Date de début du contrat invalide.' });
      await pool.query("update master_licenses set pay_frequency=$2, pay_amount=$3, currency=$4, tolerance_days=$5, contract_months=$6, contract_start=$7 where id=$1 returning id", [l.id, freq, amount, cur, tol, cm, cm > 0 ? cs : null]);
      if (cm > 0 && !l.permanent) await pool.query('update master_licenses set expires_at=$2 where id=$1 returning id', [l.id, fin.addMonths(new Date(cs + 'T23:59:59Z'), cm).toISOString()]); // la fin de la licence = la fin du contrat
      await pool.query("delete from master_payments where license_id=$1 and status='DUE' returning id", [l.id]); // les paiements déjà confirmés ne sont jamais touchés
      for (const d of fin.dueDates(body.firstDue, freq)) await pool.query('insert into master_payments(license_id, due_date, amount) values ($1,$2,$3) returning id', [l.id, d, amount]);
      await audit(s.aid, 'ECHEANCIER_DEFINI', `${l.cname} · licence ${l.id} · ${freq} · ${amount} ${cur} · tolérance ${tol} j`, req);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (fm = /^\/api\/payments\/(\d+)\/confirm$/.exec(p))) {
      // Le paiement n'est considéré reçu que sur validation du Master Admin ; le renouvellement suit la confirmation, jamais une simple déclaration.
      const method = String(body.method || '').slice(0, 40), ref = String(body.reference || '').slice(0, 80);
      if (!method) return send(res, 400, { error: 'Indiquez comment le paiement a été reçu (espèces, virement, Orange Money…).' });
      const got = await pool.query("update master_payments set status='PAID', paid_at=now(), method=$2, reference=$3, confirmed_by=$4 where id=$1 and status='DUE' returning license_id, due_date::text as due, amount", [Number(fm[1]), method, ref || null, s.aid]);
      if (!got.rowCount) return send(res, 404, { error: 'Échéance introuvable ou déjà confirmée.' });
      const pay = got.rows[0];
      const l = (await pool.query('select l.*, c.name as cname from master_licenses l join master_clients c on c.id=l.client_id where l.id=$1', [pay.license_id])).rows[0];
      let exp = l.expires_at;
      if (!l.permanent && l.status !== 'REVOKED' && !(l.contract_months > 0)) { // renouvelle (un contrat à durée fixe garde sa date de fin) la période payée à partir de la fin actuelle (ou d'aujourd'hui si déjà expirée)
        const base = l.expires_at && new Date(l.expires_at) > new Date() ? new Date(l.expires_at) : new Date();
        exp = fin.addMonths(base, fin.FREQ[l.pay_frequency] || 1).toISOString();
        await pool.query('update master_licenses set expires_at=$2 where id=$1 returning id', [l.id, exp]);
      }
      await pool.query('update master_licenses set payment_confirmed=true where id=$1 returning id', [l.id]);
      const left = (await pool.query("select count(*)::int as n, max(due_date)::text as last from master_payments where license_id=$1 and status='DUE'", [l.id])).rows[0];
      if (left.n < 2) await pool.query('insert into master_payments(license_id, due_date, amount) values ($1,$2,$3) returning id', [l.id, fin.ymd(fin.addMonths(left.last || pay.due, fin.FREQ[l.pay_frequency] || 1)), l.pay_amount || pay.amount]);
      await audit(s.aid, 'PAIEMENT_CONFIRME', `${l.cname} · licence ${l.id} · échéance ${pay.due} · ${pay.amount} ${l.currency} · ${method}${ref ? ' · ' + ref : ''}${l.permanent ? '' : ' · nouvelle expiration ' + String(exp).slice(0, 10)}`, req);
      return send(res, 200, { ok: true, expiresAt: l.permanent ? null : exp });
    }

    if (req.method === 'GET' && p === '/api/charges') {
      const { rows } = await pool.query("select id, name, provider, amount, currency, frequency, next_due::text as due, remind_days, active, last_paid_at, note from master_charges order by active desc, next_due, id");
      return send(res, 200, rows.map((r) => ({ ...r, amount: Number(r.amount), jours: fin.daysTo(r.due), etat: !r.active ? 'inactif' : fin.daysTo(r.due) < 0 ? 'retard' : fin.daysTo(r.due) === 0 ? 'jour_j' : fin.daysTo(r.due) <= r.remind_days ? 'proche' : 'a_venir' })));
    }
    if (req.method === 'POST' && p === '/api/charges') {
      const name = String(body.name || '').trim().slice(0, 80), provider = String(body.provider || '').trim().slice(0, 60), note = String(body.note || '').trim().slice(0, 200);
      const amount = Math.max(0, Math.round(Number(body.amount || 0))), cur = String(body.currency || 'GNF').toUpperCase(), fr = String(body.frequency || 'MENSUEL'), rd = Math.round(Number(body.remindDays ?? 7));
      if (!name) return send(res, 400, { error: "Donnez un nom à l'abonnement (ex. Render)." });
      if (!fin.CURRENCIES.includes(cur) && cur !== 'USD') return send(res, 400, { error: 'Devise non prise en charge.' });
      if (!fin.CH_FREQ[fr]) return send(res, 400, { error: 'Choisissez la fréquence du paiement.' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.nextDue || '')) || isNaN(Date.parse(body.nextDue))) return send(res, 400, { error: "Choisissez la date de la prochaine échéance." });
      if (!Number.isFinite(rd) || rd < 1 || rd > 60) return send(res, 400, { error: "L'alerte doit se déclencher entre 1 et 60 jours avant l'échéance." });
      const r = await pool.query('insert into master_charges(name, provider, amount, currency, frequency, next_due, remind_days, note) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [name, provider || null, amount, cur, fr, body.nextDue, rd, note || null]);
      await audit(s.aid, 'CHARGE_AJOUTEE', `${name} · ${fr} · échéance ${body.nextDue} · alerte ${rd} j avant`, req);
      return send(res, 200, { ok: true, id: r.rows[0].id });
    }
    if (req.method === 'POST' && (fm = /^\/api\/charges\/(\d+)\/(paid|delete)$/.exec(p))) {
      const c = (await pool.query('select *, next_due::text as next_due_txt from master_charges where id=$1', [Number(fm[1])])).rows[0];
      if (!c) return send(res, 404, { error: 'Abonnement introuvable.' });
      if (fm[2] === 'delete') { await pool.query('delete from master_charges where id=$1 returning id', [c.id]); await audit(s.aid, 'CHARGE_SUPPRIMEE', c.name, req); return send(res, 200, { ok: true }); }
      // « Payé » : c'est vous qui avez réglé l'abonnement ; l'échéance avance d'une période (rien n'est payé automatiquement par ce tableau de bord)
      const next = fin.ymd(fin.addMonths(new Date(String(c.next_due_txt).slice(0, 10) + 'T12:00:00Z'), fin.CH_FREQ[c.frequency]));
      await pool.query('update master_charges set next_due=$2, last_paid_at=now() where id=$1 returning id', [c.id, next]);
      await audit(s.aid, 'CHARGE_PAYEE', `${c.name} · prochaine échéance ${next}`, req);
      return send(res, 200, { ok: true, nextDue: next });
    }

    // ---------- supervision : signalements et vue d'ensemble ----------
    const dOk = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(String(x || '')) ? x : null);
    if (req.method === 'GET' && p === '/api/reports') {
      const st = url.searchParams.get('status'), cl = Number(url.searchParams.get('client')) || null;
      const { rows } = await pool.query(`select r.id, r.user_name, r.role, r.screen, r.message, r.context, r.status, r.reported_at, c.id as client_id, c.name as client_name
        from master_reports r join master_licenses l on l.id=r.license_id join master_clients c on c.id=l.client_id
        where ($1::text is null or r.status=$1) and ($2::bigint is null or c.id=$2) and ($3::date is null or r.reported_at >= $3::date) and ($4::date is null or r.reported_at < $4::date + 1) order by r.reported_at desc limit 1000`, [['NEW', 'IN_PROGRESS', 'SOLVED'].includes(st) ? st : null, cl, dOk(url.searchParams.get('from')), dOk(url.searchParams.get('to'))]);
      return send(res, 200, rows.map((r) => ({ ...r, diagnosis: diagnose(r), type: signalType(r) })));
    }
    if (req.method === 'POST' && p === '/api/reports/status') {
      const b = body; if (!['NEW', 'IN_PROGRESS', 'SOLVED'].includes(b.status)) return send(res, 400, { error: 'Statut invalide.' });
      await pool.query('update master_reports set status=$2 where id=$1 returning id', [Number(b.id) || 0, b.status]);
      await audit(s.aid, 'REPORT_STATUS', `signalement ${Number(b.id) || 0} : ${b.status}`, req);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/global') {
      const from = dOk(url.searchParams.get('from')), to = dOk(url.searchParams.get('to')), fo = url.searchParams.get('folder') || null;
      const { rows } = await pool.query(`select c.id, c.name, c.folder, c.subfolder, c.country,
        (select count(*) from master_licenses l where l.client_id=c.id) as licenses,
        (select max(l.last_check_at) from master_licenses l where l.client_id=c.id) as last_contact,
        (select max(l.app_version) from master_licenses l where l.client_id=c.id) as app_version,
        (select count(*) from master_devices d join master_licenses l on l.id=d.license_id where l.client_id=c.id) as devices,
        (select count(*) from master_devices d join master_licenses l on l.id=d.license_id where l.client_id=c.id and d.blocked) as devices_blocked,
        (select count(*) from master_reports r join master_licenses l on l.id=r.license_id where l.client_id=c.id and r.role <> 'SYSTEM' and ($1::date is null or r.reported_at >= $1::date) and ($2::date is null or r.reported_at < $2::date + 1)) as reports,
        (select count(*) from master_reports r join master_licenses l on l.id=r.license_id where l.client_id=c.id and r.role = 'SYSTEM' and ($1::date is null or r.reported_at >= $1::date) and ($2::date is null or r.reported_at < $2::date + 1)) as errors,
        (select count(*) from master_reports r join master_licenses l on l.id=r.license_id where l.client_id=c.id and r.status='NEW') as reports_open,
        (select count(*) from master_mails m join master_licenses l on l.id=m.license_id where l.client_id=c.id and m.status='SENT' and ($1::date is null or m.at >= $1::date) and ($2::date is null or m.at < $2::date + 1)) as mails_sent,
        (select count(*) from master_mails m join master_licenses l on l.id=m.license_id where l.client_id=c.id and m.status='FAILED' and ($1::date is null or m.at >= $1::date) and ($2::date is null or m.at < $2::date + 1)) as mails_failed
        from master_clients c where ($3::text is null or c.folder = $3) order by c.folder nulls last, c.name`, [from, to, fo]);
      return send(res, 200, rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /^(licenses|devices|devices_blocked|reports|errors|reports_open|mails_sent|mails_failed)$/.test(k) ? Number(v) : v]))));
    }
    if (req.method === 'GET' && p === '/api/backups') return send(res, 200, await backups.status());
    // ---------- Formules (prix fixés par le propriétaire uniquement), synthèse, factures ----------
    if (req.method === 'GET' && p === '/api/catalogue') return send(res, 200, await sous.catalogue(pool));
    if (req.method === 'POST' && p === '/api/catalogue/secteur') {
      const sec = (await pool.query('select * from master_sectors where code=$1', [String(body.code || '')])).rows[0];
      if (!sec) return send(res, 404, { error: 'Secteur inconnu.' });
      const mode = body.mode === undefined ? sec.price_mode : String(body.mode);
      if (!['FIXE', 'A_PARTIR_DE', 'DEVIS'].includes(mode)) return send(res, 400, { error: 'Type de prix invalide.' });
      let prix = body.prix === undefined ? sec.monthly_price : (body.prix === '' || body.prix === null ? null : Math.round(Number(String(body.prix).replace(/[\s ]/g, ''))));
      if (prix !== null && !(Number.isFinite(Number(prix)) && Number(prix) > 0 && Number(prix) < 1e11)) return send(res, 400, { error: 'Prix invalide (nombre entier en GNF).' });
      if (mode === 'DEVIS') prix = null;
      const libelle = body.libelle === undefined ? sec.label : String(body.libelle).trim().slice(0, 120);
      if (!libelle) return send(res, 400, { error: 'Nom du secteur obligatoire.' });
      const dispo = body.disponible === undefined ? sec.available : body.disponible === true;
      const valide = body.valide === undefined ? sec.validated : body.valide === true;
      await pool.query('update master_sectors set label=$2, price_mode=$3, monthly_price=$4, available=$5, validated=$6, description=coalesce($7, description), updated_at=now() where code=$1 returning code',
        [sec.code, libelle, mode, prix, dispo, valide, body.description === undefined ? null : String(body.description).slice(0, 300)]);
      await audit(s.aid, 'TARIF_SECTEUR', `${libelle} · ${mode} · ${prix === null ? 'sans prix' : sous.gnf(prix)} · ${dispo ? 'disponible' : 'bientôt'} · ${valide ? 'VALIDÉ' : 'brouillon'}`, req);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/catalogue/categorie') {
      const libelle = String(body.libelle || '').trim().slice(0, 120); const act = String(body.activite_libelle || '').trim().slice(0, 120);
      if (!libelle || !act) return send(res, 400, { error: 'Activité et nom de la catégorie obligatoires.' });
      const mode = ['FIXE', 'A_PARTIR_DE', 'DEVIS'].includes(body.mode) ? body.mode : 'FIXE';
      let prix = body.prix === '' || body.prix == null ? null : Math.round(Number(String(body.prix).replace(/[\s ]/g, '')));
      if (prix !== null && !(Number.isFinite(prix) && prix > 0 && prix < 1e11)) return send(res, 400, { error: 'Prix invalide (nombre entier en GNF).' });
      if (mode === 'DEVIS') prix = null;
      const ex = (await pool.query('select activity_code, max(sort) m from master_sectors where lower(activity_label)=lower($1) group by activity_code', [act])).rows[0];
      const actCode = ex ? ex.activity_code : abonnes.slugify(act).toUpperCase().replace(/-/g, '_').slice(0, 30);
      const code = (actCode + '_' + abonnes.slugify(libelle).toUpperCase().replace(/-/g, '_')).slice(0, 60);
      const sort = ex ? Number(ex.m) + 1 : 1000 + Number((await pool.query('select count(*) n from master_sectors')).rows[0].n) * 10;
      const r = await pool.query('insert into master_sectors(code, activity_code, activity_label, label, description, price_mode, monthly_price, available, validated, sort) values ($1,$2,$3,$4,$5,$6,$7,$8,false,$9) on conflict (code) do nothing returning code',
        [code, actCode, ex ? (await pool.query('select activity_label from master_sectors where activity_code=$1 limit 1', [actCode])).rows[0].activity_label : act, libelle, body.description ? String(body.description).slice(0, 300) : null, mode, prix, body.disponible !== false, sort]);
      if (!r.rowCount) return send(res, 409, { error: 'Cette catégorie existe déjà.' });
      await audit(s.aid, 'TARIF_CATEGORIE_AJOUTEE', `${act} · ${libelle} · ${prix === null ? 'sans prix' : sous.gnf(prix)} · brouillon`, req);
      return send(res, 200, { ok: true, code });
    }
    if (req.method === 'GET' && p === '/api/demandes') {
      const rows = (await pool.query("select r.*, c.label categorie, c.activity_label activite, pl.label duree from master_signup_requests r left join master_sectors c on c.code=r.sector_code left join master_plans pl on pl.code=r.plan_code order by (r.status='NOUVELLE') desc, r.created_at desc limit 200")).rows;
      return send(res, 200, rows.map((r) => ({ ...r, id: Number(r.id), monthly_price: r.monthly_price === null ? null : Number(r.monthly_price), amount: r.amount === null ? null : Number(r.amount) })));
    }
    // Demande → dossier d'entreprise : identifiant, application affectée, choix du client conservés ; rien n'est activé (essai ou paiement confirmé ensuite)
    const dd = req.method === 'POST' && /^\/api\/demandes\/(\d+)\/dossier$/.exec(p);
    if (dd) {
      const d = (await pool.query("select * from master_signup_requests where id=$1", [Number(dd[1])])).rows[0];
      if (!d) return send(res, 404, { error: 'Demande introuvable.' });
      if (d.subscriber_id) return send(res, 409, { error: 'Le dossier de cette entreprise existe déjà.' });
      const a = (await pool.query("select * from master_apps where code=$1 and status <> 'RETIREE'", [String(body.application || '')])).rows[0];
      if (!a) return send(res, 400, { error: 'Choisissez l’application de cette entreprise.' });
      const slug = abonnes.slugify(d.name) + '-' + d.id;
      const r = await pool.query(`insert into master_subscribers(slug, name, business_type, city, app_url, plan, sub_status, manager_name, manager_phone, email, source, sector_code, preferred_plan, app_code)
        values ($1,$2,(select activity_label from master_sectors where code=$3),$4,$5,'À définir','A_DEFINIR',$6,$7,$8,'DEMANDE',$3,$9,$10) on conflict (slug) do nothing returning id`,
        [slug, d.name, d.sector_code, d.city, a.base_url, d.contact_name, d.phone, d.email, d.plan_code, a.code]);
      if (!r.rowCount) return send(res, 409, { error: 'Une entreprise porte déjà cet identifiant.' });
      const sid = Number(r.rows[0].id);
      await pool.query("update master_signup_requests set status='TRAITEE', subscriber_id=$2, decided_at=now() where id=$1", [d.id, sid]);
      await sous.evenement(pool, sid, 'DOSSIER_CREE', `depuis la demande du ${new Date(d.created_at).toISOString().slice(0, 10)} · ${a.name}`);
      await audit(s.aid, 'DOSSIER_ENTREPRISE_CREE', `${d.name} · ${a.code} · ${abonnes.identifiant(sid)}`, req);
      return send(res, 200, { ok: true, id: sid, identifiant: abonnes.identifiant(sid) });
    }
    const dm = req.method === 'POST' && /^\/api\/demandes\/(\d+)$/.exec(p);
    if (dm) {
      const st = { traitee: 'TRAITEE', refusee: 'REFUSEE', nouvelle: 'NOUVELLE' }[String(body.statut || '')];
      if (!st) return send(res, 400, { error: 'Statut invalide.' });
      const r = await pool.query("update master_signup_requests set status=$2, decided_at=case when $2='NOUVELLE' then null else now() end, note=coalesce($3, note) where id=$1 returning name", [Number(dm[1]), st, body.note ? String(body.note).slice(0, 500) : null]);
      if (!r.rowCount) return send(res, 404, { error: 'Demande introuvable.' });
      await audit(s.aid, 'DEMANDE_' + st, r.rows[0].name, req); return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/catalogue/valider') {
      const valide = body.valide === true;
      const r = await pool.query('update master_sectors set validated=$1, updated_at=now() where available returning code', [valide]);
      await audit(s.aid, 'TARIFS_GRILLE', (valide ? 'grille validée' : 'grille remise en brouillon') + ' (' + r.rowCount + ' secteurs)', req);
      return send(res, 200, { ok: true, secteurs: r.rowCount });
    }
    if (req.method === 'POST' && p === '/api/catalogue/duree') {
      const pct = Math.round(Number(body.remise));
      if (!(Number.isFinite(pct) && pct >= 0 && pct <= 50)) return send(res, 400, { error: 'Réduction invalide (0 à 50 %).' });
      const r = await pool.query('update master_plans set discount_pct=$2, updated_at=now() where code=$1 returning label', [String(body.code || ''), pct]);
      if (!r.rowCount) return send(res, 404, { error: 'Durée inconnue.' });
      await audit(s.aid, 'TARIF_REDUCTION', r.rows[0].label + ' → ' + pct + ' %', req); return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/abonnements/synthese') {
      const enAttente = (await pool.query("select p.id, p.subscriber_id, s.name, p.months, p.amount, p.reference, p.method, p.source, p.created_at from master_sub_payments p join master_subscribers s on s.id=p.subscriber_id where p.status='EN_ATTENTE' order by p.created_at")).rows.map((r) => ({ ...r, amount: Number(r.amount) }));
      const derniers = (await pool.query("select p.id, s.name, p.months, p.amount, p.invoice_no, p.decided_at from master_sub_payments p join master_subscribers s on s.id=p.subscriber_id where p.status='CONFIRME' order by p.decided_at desc limit 10")).rows.map((r) => ({ ...r, amount: Number(r.amount) }));
      const demandes = Number((await pool.query("select count(*) n from master_signup_requests where status='NOUVELLE'")).rows[0].n);
      return send(res, 200, { ...(await sous.synthese(pool)), enAttente, derniers, demandes, catalogue: await sous.catalogue(pool) });
    }
    const fm2 = req.method === 'GET' && /^\/api\/factures\/(\d+)$/.exec(p);
    if (fm2) {
      const f = (await pool.query("select p.*, p.period_start::text ps, p.period_end::text pe, s.name, s.city, s.manager_name, s.app_url from master_sub_payments p join master_subscribers s on s.id=p.subscriber_id where p.id=$1 and p.status='CONFIRME'", [Number(fm2[1])])).rows[0];
      if (!f) return send(res, 404, { error: 'Facture introuvable (paiement non confirmé).' });
      return send(res, 200, sous.factureHtml(f));
    }

    // ---------- Applications (registre) et notifications ----------
    if (req.method === 'GET' && p === '/api/docs/protocole') return send(res, 200, PROTOCOLE_HTML);
    if (req.method === 'GET' && p === '/api/applications') {
      const apps = (await pool.query('select * from master_apps order by sort, name')).rows;
      const subs = (await pool.query("select s.*, (select count(*) from master_sub_payments p where p.subscriber_id=s.id and p.status='EN_ATTENTE') as paiements_en_attente from master_subscribers s")).rows;
      const lic = (await pool.query("select count(distinct client_id)::int clients, count(*)::int licences, max(last_check_at) dernier from master_licenses")).rows[0];
      const dev = (await pool.query("select count(*)::int n from master_devices where not blocked")).rows[0];
      const cat = await sous.catalogue(pool);
      const out = [];
      for (const a of apps) {
        const mine = subs.filter((x) => x.app_code === a.code);
        let raccordes = 0;
        if (a.connection === 'LECTURE') for (const x of mine) { const i = await abonnes.inspectCached(x, { secret: cfg.linkSecret, fetchFn: cfg.fetchFn }); if (i.tech && i.tech.raccorde) raccordes++; }
        const st = { entreprises: a.connection === 'LICENCE' ? lic.clients : mine.length, raccordes, dernierControle: lic.dernier };
        const utilisateurs = a.connection === 'LICENCE' ? dev.n : mine.reduce((t, x) => t + (x.users_count ? Number(x.users_count) : 0), 0);
        const offres = cat.activites.filter((ac) => ac.libelle === a.category).flatMap((ac) => ac.categories.map((c) => ({ libelle: c.libelle, mensuel: c.mensuel, statut: c.statut, valide: c.valide })));
        out.push({ code: a.code, nom: a.name, categorie: a.category, description: a.description, version: a.last_version || a.version, statut: a.status, connexionType: a.connection, adresse: a.base_url,
          entreprises: st.entreprises, utilisateurs: a.connection === 'LECTURE' && !utilisateurs ? null : utilisateurs, licences: a.connection === 'LICENCE' ? lic.licences : null, offres,
          etat: centre.connexion(a, st), vu: a.connection === 'LICENCE' ? lic.dernier : a.last_seen_at, derniereErreur: a.last_error });
      }
      return send(res, 200, out);
    }
    if (req.method === 'POST' && p === '/api/applications') {
      const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40); const nom = String(body.nom || '').trim().slice(0, 120);
      if (code.length < 2 || !nom) return send(res, 400, { error: 'Code (lettres, chiffres, tirets) et nom obligatoires.' });
      const url2 = body.adresse ? String(body.adresse).trim() : ''; if (url2 && !/^https:\/\/[a-z0-9.-]+(\/[^\s]*)?$/i.test(url2)) return send(res, 400, { error: 'Adresse https invalide.' });
      const r = await pool.query("insert into master_apps(code, name, category, description, base_url, connection, status, sort) values ($1,$2,$3,$4,$5,'PROTOCOLE','EN_ATTENTE',100) on conflict (code) do nothing returning code",
        [code, nom, body.categorie ? String(body.categorie).slice(0, 120) : null, body.description ? String(body.description).slice(0, 300) : null, url2 || null]);
      if (!r.rowCount) return send(res, 409, { error: 'Ce code existe déjà.' });
      await audit(s.aid, 'APP_AJOUTEE', code + ' · ' + nom, req); return send(res, 200, { ok: true, code });
    }
    const apm = /^\/api\/applications\/([A-Z0-9-]{2,40})(\/cle|\/cle\/renouveler)?$/.exec(p);
    if (apm) {
      const a = (await pool.query('select * from master_apps where code=$1', [apm[1]])).rows[0];
      if (!a) return send(res, 404, { error: 'Application inconnue.' });
      if (apm[2] === '/cle' && req.method === 'GET') {
        if (a.connection !== 'PROTOCOLE') return send(res, 400, { error: 'Cette application se connecte autrement (licence ou lecture seule).' });
        if (!cfg.linkSecret) return send(res, 503, { error: 'MASTER_LINK_SECRET n’est pas défini sur le serveur.' });
        await audit(s.aid, 'APP_CLE_AFFICHEE', a.code, req);
        return send(res, 200, { code: a.code, cle: centre.cleApp(cfg.linkSecret, a.code, a.key_version), version: a.key_version, master: MASTER_URL, protocole: centre.PROTOCOLE });
      }
      if (apm[2] === '/cle/renouveler' && req.method === 'POST') {
        await pool.query('update master_apps set key_version=key_version+1, updated_at=now() where code=$1', [a.code]);
        await audit(s.aid, 'APP_CLE_RENOUVELEE', a.code + ' (l’ancienne clé ne marche plus)', req); return send(res, 200, { ok: true });
      }
      if (!apm[2] && req.method === 'POST') {
        const statut = body.statut === undefined ? a.status : String(body.statut);
        if (!['ACTIVE', 'EN_ATTENTE', 'SUSPENDUE', 'RETIREE'].includes(statut)) return send(res, 400, { error: 'Statut invalide.' });
        const url2 = body.adresse === undefined ? a.base_url : String(body.adresse || '').trim() || null; if (url2 && !/^https:\/\/[a-z0-9.-]+(\/[^\s]*)?$/i.test(url2)) return send(res, 400, { error: 'Adresse https invalide.' });
        await pool.query('update master_apps set status=$2, base_url=$3, description=coalesce($4, description), version=coalesce($5, version), updated_at=now() where code=$1 returning code',
          [a.code, statut, url2, body.description ? String(body.description).slice(0, 300) : null, body.version ? String(body.version).slice(0, 40) : null]);
        await audit(s.aid, 'APP_MODIFIEE', `${a.code} · ${a.status} → ${statut}`, req); return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Introuvable' });
    }
    if (req.method === 'GET' && p === '/api/notifications') {
      const toutes = url.searchParams.get('toutes') === '1';
      const rows = (await pool.query(`select id, at, kind, level, title, body, screen, ref, read_at from master_notifications ${toutes ? '' : 'where read_at is null'} order by at desc limit 200`)).rows.map((r) => ({ ...r, id: Number(r.id), ref: r.ref === null ? null : Number(r.ref) }));
      const nonLues = (await pool.query('select count(*)::int n from master_notifications where read_at is null')).rows[0].n;
      return send(res, 200, { nonLues, notifications: rows });
    }
    if (req.method === 'POST' && p === '/api/notifications/lues') {
      const r = body.toutes === true ? await pool.query('update master_notifications set read_at=now() where read_at is null returning id')
        : await pool.query('update master_notifications set read_at=now() where id=$1 and read_at is null returning id', [Number(body.id) || 0]);
      return send(res, 200, { ok: true, lues: r.rowCount });
    }

    // ---------- Mes abonnés (applications commerciales raccordées en lecture seule) ----------
    if (req.method === 'GET' && p === '/api/abonnes') {
      const subs = (await pool.query("select s.*, (select count(*) from master_sub_payments p where p.subscriber_id=s.id and p.status='EN_ATTENTE') as paiements_en_attente from master_subscribers s order by s.name")).rows;
      const fresh = url.searchParams.get('frais') === '1';
      const list = await Promise.all(subs.map(async (x) => abonnes.summarize(x, await abonnes.inspectCached(x, { secret: cfg.linkSecret, fetchFn: cfg.fetchFn, fresh }))));
      return send(res, 200, list);
    }
    const am = /^\/api\/abonnes\/(\d+)(\/raccordement|\/historique|\/essai|\/statut|\/paiements|\/paiements\/\d+\/(?:confirmer|refuser))?$/.exec(p);
    if (am) {
      const x = (await pool.query("select s.*, (select count(*) from master_sub_payments p where p.subscriber_id=s.id and p.status='EN_ATTENTE') as paiements_en_attente from master_subscribers s where s.id=$1", [Number(am[1])])).rows[0];
      if (!x) return send(res, 404, { error: 'Abonné introuvable.' });
      const deps = { notify, send: (to, sub, txt) => sendEmail(to, sub, txt) };
      const fail2 = (e) => send(res, e.status || 500, { error: e.status ? e.message : 'Erreur serveur.' });
      if (req.method === 'GET' && am[2] === '/historique') {
        const q = async (sql) => (await pool.query(sql, [x.id])).rows;
        return send(res, 200, {
          paiements: (await q("select id, plan_code, months, amount, currency, status, method, reference, source, period_start::text, period_end::text, invoice_no, created_at, decided_at, note from master_sub_payments where subscriber_id=$1 order by created_at desc")).map((r) => ({ ...r, amount: Number(r.amount) })),
          evenements: await q('select at, kind, detail from master_sub_events where subscriber_id=$1 order by at desc limit 200'),
          messages: await q('select at, kind, channel, recipient, status, subject, body from master_sub_messages where subscriber_id=$1 order by at desc limit 100'),
        });
      }
      if (req.method === 'POST' && am[2] === '/essai') {
        try { const r = await sous.demarrerEssai(pool, x.id, deps); await audit(s.aid, 'ABONNE_ESSAI', x.name + ' ' + r.debut + ' → ' + r.fin, req); return send(res, 200, r); } catch (e) { return fail2(e); }
      }
      if (req.method === 'POST' && am[2] === '/statut') {
        try { await sous.changerStatut(pool, x.id, String(body.action || ''), String(body.motif || '').slice(0, 300), deps); await audit(s.aid, 'ABONNE_STATUT', x.name + ' · ' + body.action, req); return send(res, 200, { ok: true }); } catch (e) { return fail2(e); }
      }
      if (req.method === 'POST' && am[2] === '/paiements') {
        try { const id = await sous.nouveauPaiement(pool, x.id, { plan: String(body.formule || ''), method: String(body.moyen || '').slice(0, 40), reference: String(body.reference || '').slice(0, 80), source: 'MASTER' }); await audit(s.aid, 'ABONNE_PAIEMENT_SAISI', x.name + ' · ' + body.formule, req); return send(res, 200, { id }); } catch (e) { return fail2(e); }
      }
      const pm = am[2] && /^\/paiements\/(\d+)\/(confirmer|refuser)$/.exec(am[2]);
      if (req.method === 'POST' && pm) {
        const own = (await pool.query('select 1 from master_sub_payments where id=$1 and subscriber_id=$2', [Number(pm[1]), x.id])).rowCount;
        if (!own) return send(res, 404, { error: 'Paiement introuvable.' });
        try {
          if (pm[2] === 'confirmer') { const r = await sous.confirmerPaiement(pool, Number(pm[1]), deps); await audit(s.aid, 'ABONNE_PAIEMENT_CONFIRME', x.name + ' · ' + r.facture, req); abonnes.resetCache(); return send(res, 200, r); }
          await sous.refuserPaiement(pool, Number(pm[1]), String(body.motif || '').slice(0, 300)); await audit(s.aid, 'ABONNE_PAIEMENT_REFUSE', x.name, req); return send(res, 200, { ok: true });
        } catch (e) { return fail2(e); }
      }
      if (req.method === 'GET' && am[2] === '/raccordement') {
        const sql = abonnes.installSql(x.slug, cfg.linkSecret);
        if (!sql) return send(res, 503, { error: 'Raccordement indisponible : MASTER_LINK_SECRET n’est pas encore défini sur le serveur.' });
        await audit(s.aid, 'ABONNE_CODE_RACCORDEMENT', x.name, req); return send(res, 200, { sql });
      }
      if (req.method === 'GET') return send(res, 200, { ...abonnes.summarize(x, await abonnes.inspectCached(x, { secret: cfg.linkSecret, fetchFn: cfg.fetchFn, fresh: url.searchParams.get('frais') === '1' })), tarif: await sous.tarifDe(pool, x) });
      if (req.method === 'POST') {
        const str = (v, n = 200) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim().slice(0, n));
        // Fiche seulement : l'état et les dates d'abonnement ne changent que par l'essai, un paiement confirmé ou une décision (historisés)
        const mail = str(body.email, 120); if (mail && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(mail)) return send(res, 400, { error: 'Adresse e-mail invalide.' });
        let secteur = x.sector_code;
        if (body.secteur !== undefined) { secteur = body.secteur ? String(body.secteur) : null; if (secteur && !(await pool.query('select 1 from master_sectors where code=$1', [secteur])).rowCount) return send(res, 400, { error: 'Secteur inconnu.' }); }
        let pm = x.custom_monthly_price;
        if (body.prix_mensuel !== undefined) { pm = body.prix_mensuel === '' || body.prix_mensuel === null ? null : Math.round(Number(String(body.prix_mensuel).replace(/[\s ]/g, ''))); if (pm !== null && !(Number.isFinite(pm) && pm > 0 && pm < 1e11)) return send(res, 400, { error: 'Prix mensuel invalide (nombre entier en GNF).' }); }
        await pool.query('update master_subscribers set manager_name=$2, manager_phone=$3, city=$4, note=$5, email=$6, sector_code=$7, custom_monthly_price=$8, updated_at=now() where id=$1 returning id',
          [x.id, str(body.responsable, 120) ?? x.manager_name, str(body.telephone, 40) ?? x.manager_phone, str(body.ville, 80) ?? x.city, str(body.note, 1000) ?? x.note, body.email === '' ? null : (mail ?? x.email), secteur, pm]);
        if (secteur !== x.sector_code || String(pm ?? '') !== String(x.custom_monthly_price ?? '')) await sous.evenement(pool, x.id, 'TARIF_CLIENT', `secteur ${secteur || '—'} · prix mensuel propre ${pm ? sous.gnf(pm) : '—'}`);
        await sous.evenement(pool, x.id, 'FICHE_MODIFIEE', '');
        await audit(s.aid, 'ABONNE_MODIFIE', x.name, req); return send(res, 200, { ok: true });
      }
    }
    if (req.method === 'GET' && p === '/api/mails') {
      const st = url.searchParams.get('status'), cl = Number(url.searchParams.get('client')) || null;
      const { rows } = await pool.query(`select m.id, m.at, m.recipient, m.subject, m.status, m.error, m.message, c.id as client_id, c.name as client_name
        from master_mails m join master_licenses l on l.id=m.license_id join master_clients c on c.id=l.client_id
        where ($1::text is null or m.status=$1) and ($2::bigint is null or c.id=$2) and ($3::date is null or m.at >= $3::date) and ($4::date is null or m.at < $4::date + 1) order by m.at desc limit 1000`, [['SENT', 'FAILED', 'SIMULATED'].includes(st) ? st : null, cl, dOk(url.searchParams.get('from')), dOk(url.searchParams.get('to'))]);
      return send(res, 200, rows);
    }
    if (req.method === 'GET' && p === '/api/overview') {
      const q = async (sql) => Number((await pool.query(sql)).rows[0].n);
      return send(res, 200, {
        newReports: await q("select count(*) n from master_reports where status='NEW'"),
        devices24h: await q("select count(*) n from master_devices where last_seen_at > now() - interval '24 hours' and not blocked"),
        devicesBlocked: await q('select count(*) n from master_devices where blocked'),
        mailsFailed7d: await q("select count(*) n from master_mails where status='FAILED' and at > now() - interval '7 days'"),
        errors7d: await q("select count(*) n from master_reports where role='SYSTEM' and reported_at > now() - interval '7 days'"),
        dbMb: Math.round((await q('select pg_database_size(current_database()) n')) / 104857.6) / 10,
        version: (() => { try { return require('../package.json').version; } catch (e) { return null; } })(),
      });
    }

    // Activité réelle des installations clients, jour par jour (licences créées, e-mails envoyés, signalements reçus)
    if (req.method === 'GET' && p === '/api/activity') {
      const days = Math.min(90, Math.max(7, Number(url.searchParams.get('days')) || 30));
      const { rows } = await pool.query(`select to_char(d::date,'YYYY-MM-DD') as day,
        (select count(*) from master_licenses where created_at::date = d::date) as licenses,
        (select count(*) from master_mails where at::date = d::date) as mails,
        (select count(*) from master_reports where reported_at::date = d::date) as reports
        from generate_series(current_date - ($1::int - 1), current_date, interval '1 day') d order by d`, [days]);
      return send(res, 200, rows.map((r) => ({ day: r.day, licenses: Number(r.licenses), mails: Number(r.mails), reports: Number(r.reports) })));
    }

    // ---------- clients et licences ----------
    const endOfDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(v + 'T23:59:59Z') : new Date(v));
    const str = (v, n = 200) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim().slice(0, n));
    const color = (v) => (/^#[0-9A-Fa-f]{6}$/.test(String(v || '')) ? v : null);
    const clientFields = (b) => [str(b.name, 120), str(b.contactName), str(b.email), str(b.phone, 40), str(b.country, 60), color(b.brandColor), str(b.logoUrl, 400), str(b.notes, 1000)];
    if (req.method === 'GET' && p === '/api/clients') {
      const { rows } = await pool.query(`select c.*, (select coalesce(json_agg(json_build_object('id', l.id, 'status', l.status, 'plan', l.plan, 'hint', l.code_hint, 'permanent', l.permanent,
          'expiresAt', l.expires_at, 'activatedAt', l.activated_at, 'lastCheckAt', l.last_check_at, 'maxDevices', l.max_devices, 'modules', l.modules, 'paymentConfirmed', l.payment_confirmed, 'instanceUrl', l.instance_url, 'appVersion', l.app_version, 'reason', l.status_reason) order by l.id), '[]'::json)
          from master_licenses l where l.client_id=c.id) as licenses from master_clients c order by c.id desc`);
      return send(res, 200, rows.map((c) => ({ ...c, licenses: (typeof c.licenses === 'string' ? JSON.parse(c.licenses) : c.licenses).map((l) => ({ ...l, effective: lic.effectiveStatus({ status: l.status, permanent: l.permanent, expires_at: l.expiresAt }) })) })));
    }
    if (req.method === 'POST' && p === '/api/clients') {
      const f = clientFields(body); if (!f[0]) return send(res, 400, { error: 'Le nom du client est obligatoire.' });
      const { rows } = await pool.query('insert into master_clients(name, contact_name, email, phone, country, brand_color, logo_url, notes) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', f);
      await audit(s.aid, 'CLIENT_CREE', f[0], req); return send(res, 200, { id: rows[0].id });
    }
    let m;
    if (req.method === 'POST' && (m = /^\/api\/clients\/(\d+)$/.exec(p))) {
      const f = clientFields(body); if (!f[0]) return send(res, 400, { error: 'Le nom du client est obligatoire.' });
      const r = await pool.query('update master_clients set name=$2, contact_name=$3, email=$4, phone=$5, country=$6, brand_color=$7, notes=$8 where id=$1 returning id', [Number(m[1]), f[0], f[1], f[2], f[3], f[4], f[5], f[7]]);
      if (!r.rows.length) return send(res, 404, { error: 'Client introuvable.' });
      await audit(s.aid, 'CLIENT_MODIFIE', f[0], req); return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (m = /^\/api\/clients\/(\d+)\/folder$/.exec(p))) {
      const fo = str(body.folder, 80), sf = fo ? str(body.subfolder, 80) : null;
      const r = await pool.query('update master_clients set folder=$2, subfolder=$3 where id=$1 returning name', [Number(m[1]), fo, sf]);
      if (!r.rows.length) return send(res, 404, { error: 'Client introuvable.' });
      await audit(s.aid, 'CLIENT_CLASSE', r.rows[0].name + ' → ' + (fo || 'sans dossier') + (sf ? ' / ' + sf : ''), req); return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (m = /^\/api\/clients\/(\d+)\/logo$/.exec(p))) {
      const cid = Number(m[1]), ex = (await pool.query('select name from master_clients where id=$1', [cid])).rows[0];
      if (!ex) return send(res, 404, { error: 'Client introuvable.' });
      const d = String(body.dataUrl || '');
      if (!d) {
        await pool.query('delete from master_client_logos where client_id=$1', [cid]);
        await pool.query('update master_clients set logo_url=null where id=$1', [cid]);
        await audit(s.aid, 'LOGO_RETIRE', ex.name, req); return send(res, 200, { ok: true });
      }
      if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(d) || d.length > 200000) return send(res, 400, { error: 'Logo invalide : PNG ou JPEG, 150 Ko maximum.' });
      await pool.query('insert into master_client_logos(client_id, data) values ($1,$2) on conflict (client_id) do update set data=$2, updated_at=now()', [cid, d]);
      await pool.query('update master_clients set logo_url=$2 where id=$1', [cid, MASTER_URL + '/logo/' + cid + '.png?v=' + Date.now()]);
      await audit(s.aid, 'LOGO_ENVOYE', ex.name, req); return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (m = /^\/api\/clients\/(\d+)\/licenses$/.exec(p))) {
      const cl = (await pool.query('select * from master_clients where id=$1', [Number(m[1])])).rows[0]; if (!cl) return send(res, 404, { error: 'Client introuvable.' });
      const permanent = body.permanent === true; let exp = null;
      if (!permanent) { exp = body.expiresAt ? endOfDay(body.expiresAt) : null; if (!exp || isNaN(exp) || exp < new Date()) return send(res, 400, { error: 'Choisissez une date d\'expiration future, ou une licence permanente.' }); }
      const maxDevices = Math.min(Math.max(parseInt(body.maxDevices, 10) || 50, 1), 5000);
      const code = lic.newActivationCode();
      const r = await pool.query('insert into master_licenses(client_id, code_hash, code_hint, plan, max_devices, permanent, expires_at, modules, payment_confirmed) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id',
        [cl.id, lic.hashActivation(code), lic.codeHint(code), str(body.plan, 40) || 'standard', maxDevices, permanent, exp ? exp.toISOString() : null, body.commercial === false ? '' : 'COMMERCIAL', body.paid === true]);
      await audit(s.aid, 'LICENCE_CREEE', `${cl.name} · licence ${r.rows[0].id}`, req);
      return send(res, 200, { id: r.rows[0].id, code });
    }
    if (req.method === 'POST' && (m = /^\/api\/licenses\/(\d+)\/action$/.exec(p))) {
      const l = (await pool.query('select l.*, c.name as cname from master_licenses l join master_clients c on c.id=l.client_id where l.id=$1', [Number(m[1])])).rows[0];
      if (!l) return send(res, 404, { error: 'Licence introuvable.' });
      const reason = str(body.reason, 300); const a = body.action;
      if (a === 'suspend' || a === 'revoke') {
        if (!reason) return send(res, 400, { error: 'Indiquez le motif.' });
        if (l.status === 'REVOKED') return send(res, 400, { error: 'Licence déjà révoquée.' });
        await pool.query('update master_licenses set status=$2, status_reason=$3 where id=$1 returning id', [l.id, a === 'suspend' ? 'SUSPENDED' : 'REVOKED', reason]);
        await audit(s.aid, a === 'suspend' ? 'LICENCE_SUSPENDUE' : 'LICENCE_REVOQUEE', `${l.cname} · licence ${l.id} · ${reason}`, req); return send(res, 200, { ok: true });
      }
      if (a === 'reactivate') {
        if (l.status !== 'SUSPENDED') return send(res, 400, { error: 'Seule une licence suspendue peut être rétablie.' });
        await pool.query("update master_licenses set status=$2, status_reason=null where id=$1 returning id", [l.id, l.instance_id ? 'ACTIVE' : 'PENDING']);
        await audit(s.aid, 'LICENCE_RETABLIE', `${l.cname} · licence ${l.id}`, req); return send(res, 200, { ok: true });
      }
      if (a === 'newcode') { // nouveau code : l'ancien est annulé et l'installation devra être réactivée
        if (l.status === 'REVOKED') return send(res, 400, { error: 'Licence révoquée : créez une nouvelle licence.' });
        const code = lic.newActivationCode();
        await pool.query("update master_licenses set code_hash=$2, code_hint=$3, status='PENDING', instance_id=null, instance_url=null, instance_key_hash=null, activated_at=null, status_reason=null where id=$1 returning id", [l.id, lic.hashActivation(code), lic.codeHint(code)]);
        await audit(s.aid, 'LICENCE_NOUVEAU_CODE', `${l.cname} · licence ${l.id}`, req); return send(res, 200, { code });
      }
      return send(res, 400, { error: 'Action inconnue.' });
    }
    // ---------- suppression, prolongation, appareils, export, réinitialisation ----------
    const effOf = (l) => lic.effectiveStatus(l);
    if (req.method === 'POST' && (m = /^\/api\/licenses\/(\d+)\/delete$/.exec(p))) {
      const l = (await pool.query('select l.*, c.name as cname from master_licenses l join master_clients c on c.id=l.client_id where l.id=$1', [Number(m[1])])).rows[0];
      if (!l) return send(res, 404, { error: 'Licence introuvable.' });
      const e = effOf(l);
      if (e !== 'REVOKED' && e !== 'EXPIRED') return send(res, 400, { error: 'Seule une licence révoquée ou expirée peut être supprimée. Révoquez-la d\'abord.' });
      await pool.query('delete from master_licenses where id=$1 returning id', [l.id]);
      await audit(s.aid, 'LICENCE_SUPPRIMEE', `${l.cname} · licence ${l.id} (${e})`, req); return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (m = /^\/api\/clients\/(\d+)\/delete$/.exec(p))) {
      const cl = (await pool.query('select * from master_clients where id=$1', [Number(m[1])])).rows[0]; if (!cl) return send(res, 404, { error: 'Client introuvable.' });
      const ls = (await pool.query('select * from master_licenses where client_id=$1', [cl.id])).rows;
      if (ls.some((l) => effOf(l) === 'ACTIVE')) return send(res, 400, { error: 'Ce client a une licence active. Révoquez-la d\'abord.' });
      await pool.query('delete from master_clients where id=$1 returning id', [cl.id]); // licences et appareils supprimés en cascade
      await audit(s.aid, 'CLIENT_SUPPRIME', `${cl.name} · ${ls.length} licence(s) supprimée(s)`, req); return send(res, 200, { ok: true, licenses: ls.length });
    }
    if (req.method === 'POST' && (m = /^\/api\/licenses\/(\d+)\/extend$/.exec(p))) {
      const l = (await pool.query('select l.*, c.name as cname from master_licenses l join master_clients c on c.id=l.client_id where l.id=$1', [Number(m[1])])).rows[0];
      if (!l) return send(res, 404, { error: 'Licence introuvable.' });
      if (l.status === 'REVOKED') return send(res, 400, { error: 'Licence révoquée : créez une nouvelle licence.' });
      const permanent = body.permanent === true; let exp = l.expires_at;
      if (permanent) exp = null; else if (body.expiresAt) { const d = endOfDay(body.expiresAt); if (isNaN(d) || d < new Date()) return send(res, 400, { error: 'Choisissez une date future.' }); exp = d.toISOString(); }
      else if (!l.permanent) { /* seulement le nombre d'appareils */ } else return send(res, 400, { error: 'Choisissez une date ou laissez la licence permanente.' });
      const maxDevices = body.maxDevices ? Math.min(Math.max(parseInt(body.maxDevices, 10) || l.max_devices, 1), 5000) : l.max_devices;
      await pool.query('update master_licenses set permanent=$2, expires_at=$3, max_devices=$4 where id=$1 returning id', [l.id, permanent, exp, maxDevices]);
      if (typeof body.paid === 'boolean') await pool.query('update master_licenses set payment_confirmed=$2 where id=$1 returning id', [l.id, body.paid]);
      if (typeof body.commercial === 'boolean') await pool.query('update master_licenses set modules=$2 where id=$1 returning id', [l.id, body.commercial ? 'COMMERCIAL' : '']);
      await audit(s.aid, 'LICENCE_PROLONGEE', `${l.cname} · licence ${l.id} · ${permanent ? 'permanente' : (exp ? String(new Date(exp).toISOString()).slice(0, 10) : '—')} · ${maxDevices} appareils`, req);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && (m = /^\/api\/licenses\/(\d+)\/devices$/.exec(p))) {
      const { rows } = await pool.query('select device_id, name, last_seen_at, blocked, disconnect_requested from master_devices where license_id=$1 order by last_seen_at desc nulls last', [Number(m[1])]);
      return send(res, 200, rows);
    }
    if (req.method === 'POST' && (m = /^\/api\/licenses\/(\d+)\/devices\/action$/.exec(p))) {
      const a = body.action; const did = String(body.deviceId || '');
      if (!['block', 'unblock', 'disconnect'].includes(a)) return send(res, 400, { error: 'Action inconnue.' });
      const col = a === 'disconnect' ? 'disconnect_requested=true' : `blocked=${a === 'block'}`;
      const r = await pool.query(`update master_devices set ${col} where license_id=$1 and device_id=$2 returning id`, [Number(m[1]), did]);
      if (!r.rows.length) return send(res, 404, { error: 'Appareil introuvable.' });
      await audit(s.aid, 'APPAREIL_' + a.toUpperCase(), `licence ${m[1]} · ${did.slice(0, 40)}`, req); return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && (p === '/api/export/clients.csv' || p === '/api/export/licenses.csv')) {
      const rows = (await pool.query('select l.*, c.name as cname, c.country, c.contact_name, c.email, c.phone from master_licenses l right join master_clients c on c.id=l.client_id order by c.id, l.id')).rows;
      const day = new Date().toISOString().slice(0, 10); const d = (v) => (v ? new Date(v).toISOString().slice(0, 10) : '');
      await audit(s.aid, 'EXPORT_CSV', p.split('/').pop(), req);
      if (p.endsWith('clients.csv')) {
        const cs = (await pool.query('select * from master_clients order by id')).rows;
        return sendCsv(res, `clients-${day}.csv`, [['N°', 'Client', 'Contact', 'Téléphone', 'E-mail', 'Pays', 'Créé le', 'Nombre de licences']].concat(cs.map((c) => [c.id, c.name, c.contact_name, c.phone, c.email, c.country, d(c.created_at), rows.filter((l) => String(l.client_id) === String(c.id)).length])));
      }
      const SL = { PENDING: 'En attente', ACTIVE: 'Active', SUSPENDED: 'Suspendue', REVOKED: 'Révoquée', EXPIRED: 'Expirée' };
      return sendCsv(res, `licences-${day}.csv`, [['N° licence', 'Client', 'Statut', 'Formule', 'Appareils max', 'Permanente', 'Expire le', 'Activée le', 'Dernier contact', 'Version', 'Code (4 derniers)']].concat(
        rows.filter((l) => l.id).map((l) => [l.id, l.cname, SL[effOf(l)] || effOf(l), l.plan, l.max_devices, l.permanent ? 'oui' : 'non', d(l.expires_at), d(l.activated_at), d(l.last_check_at), l.app_version, l.code_hint])));
    }
    if (req.method === 'POST' && p === '/api/reset') {
      if (resetLimited(req)) return send(res, 429, { error: 'Trop de tentatives.' });
      if (String(body.word || '').trim() !== 'SUPPRIMER') return send(res, 400, { error: 'Tapez exactement le mot SUPPRIMER.' });
      const a = (await pool.query('select * from master_admins where id=$1', [s.aid])).rows[0];
      if (!a || !a.totp_secret || !auth.verifyTotp(a.totp_secret, body.code)) { await audit(s.aid, 'REINIT_REFUSEE', 'code à 6 chiffres incorrect', req); return send(res, 401, { error: 'Code à 6 chiffres incorrect.' }); }
      const n = (await pool.query('select (select count(*) from master_clients)::int as c, (select count(*) from master_licenses)::int as l')).rows[0];
      await pool.query('delete from master_clients returning id'); // licences et appareils en cascade ; administrateurs, clés de signature et journal d'audit conservés
      await audit(s.aid, 'REINIT_TEST', `${n.c} client(s) et ${n.l} licence(s) supprimés`, req); return send(res, 200, { ok: true, clients: n.c, licenses: n.l });
    }
    return send(res, 404, { error: 'Introuvable' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => { console.error('[master]', e.message); if (!res.headersSent) send(res, 500, { error: 'Erreur du serveur.' }); });
  });
  server.alerte = notify;
  return server;
}

async function bootstrapAdmin(pool, cfg) {
  const { rows } = await pool.query('select count(*)::int as n from master_admins');
  if (rows[0].n > 0) return false;
  if (!cfg.adminEmail || !cfg.adminPassword) { console.warn('[master] Aucun administrateur : définissez MASTER_ADMIN_EMAIL et MASTER_ADMIN_PASSWORD.'); return false; }
  const prob = auth.passwordProblem(cfg.adminPassword); if (prob) throw new Error('MASTER_ADMIN_PASSWORD refusé : ' + prob);
  await pool.query('insert into master_admins(email, password_hash) values ($1,$2) returning id', [cfg.adminEmail.trim().toLowerCase(), auth.hashPassword(cfg.adminPassword)]);
  console.log('[master] Administrateur créé : ' + cfg.adminEmail + ' (double authentification à activer à la première connexion)');
  return true;
}

function configFromEnv(env = process.env) {
  const sessionSecret = env.MASTER_SESSION_SECRET || '';
  if (sessionSecret.length < 32) throw new Error('MASTER_SESSION_SECRET manquant ou trop court (32 caractères minimum).');
  return { sessionSecret, adminEmail: env.MASTER_ADMIN_EMAIL, adminPassword: env.MASTER_ADMIN_PASSWORD, insecureCookies: env.MASTER_INSECURE_COOKIES === '1', port: Number(env.PORT || 3100),
    linkSecret: (env.MASTER_LINK_SECRET || '').length >= 32 ? env.MASTER_LINK_SECRET : '', signupKey: (env.MASTER_SIGNUP_KEY || '').length >= 32 ? env.MASTER_SIGNUP_KEY : '' };
}

if (require.main === module) {
  (async () => {
    const cfg = configFromEnv(); const pool = makePool();
    await migrate(pool); await bootstrapAdmin(pool, cfg);
    const app = createApp(pool, cfg); const notify = app.alerte;
    app.listen(cfg.port, () => console.log('[master] en ligne sur le port ' + cfg.port));
    // Applications branchées par le protocole commun : alerte si l'une d'elles reste sans nouvelles (toutes les 30 min)
    setInterval(() => centre.surveiller(pool, notify).catch((e) => console.error('[master] surveillance applis :', e.message)), 30 * 60 * 1000).unref();
    // Garder le Master éveillé (offre gratuite Render : mise en veille après 15 min sans visite) de 6 h à 23 h, heure de Conakry (UTC).
    // La nuit, il peut dormir : cela économise les 750 heures gratuites du mois partagées entre tous les services Render.
    const kw = /^(\d{1,2})-(\d{1,2})$/.exec(process.env.MASTER_KEEPALIVE || '6-23');
    if (process.env.RENDER_EXTERNAL_URL && kw) setInterval(() => {
      const h = new Date().getUTCHours(); if (h < Number(kw[1]) || h >= Number(kw[2])) return;
      fetch(MASTER_URL + '/health', { headers: { 'user-agent': 'SYL-Master-reveil' } }).catch(() => {});
    }, 10 * 60 * 1000).unref();
    // Rappels d'échéances : contrôle toutes les heures (et 1 min après le démarrage, pour rattraper un hébergement endormi)
    const rem = () => Promise.all([fin.runReminders(pool, notify), fin.runChargeReminders(pool, notify)]).catch((e) => console.error('[master] rappels :', e.message));
    setTimeout(rem, 60 * 1000); setInterval(rem, 60 * 60 * 1000);
    // Abonnés : rappels d'essai et d'échéance, impayés (toutes les heures, et au réveil)
    const subRem = () => sous.runRappels(pool, { notify, send: (to, sub, txt) => sendEmail(to, sub, txt) }).catch((e) => console.error('[master] rappels abonnés :', e.message));
    setTimeout(subRem, 90 * 1000); setInterval(subRem, 60 * 60 * 1000);
    // Surveillance de BRAKA toutes les 5 min : alerte téléphone (ntfy/e-mail) dès qu'une anomalie rouge apparaît ou que BRAKA ne répond plus
    const bUrl = String(process.env.BARAKA_URL || '').replace(/\/$/, ''), bKey = process.env.BARAKA_LINK_KEY || '';
    if (bUrl && bKey) setInterval(async () => {
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 55000);
        const r = await fetch(bUrl + '/api/link/health', { headers: { 'x-link-key': bKey }, signal: ctl.signal }).finally(() => clearTimeout(t));
        const h = await r.json();
        for (const a of (h.alertes || []).filter((x) => x.niveau === 'rouge')) notify('braka-' + a.type + '-' + (a.ref || ''), 'BRAKA — ' + a.type.replace(/_/g, ' '), a.message);
      } catch (e) { notify('braka-injoignable', 'BRAKA — injoignable', "BRAKA ne répond pas (panne ou réveil de l'hébergement). Vérifiez l'état du service."); }
    }, 5 * 60 * 1000);
    // Contrôle toutes les 6 h : alerte immédiate si la sauvegarde quotidienne n'a pas réussi depuis plus de 36 h (si le suivi est configuré)
    setInterval(async () => { try { const b = await backups.status(); if (b.configured && b.state === 'STALE') notify('backup', 'SYL MASTER — sauvegarde en retard', 'La dernière sauvegarde réussie date de ' + (b.hoursSinceSuccess == null ? 'plus de 15 jours' : b.hoursSinceSuccess + ' h') + '. Ouvrez Master > Sauvegardes.'); } catch (e) {} }, 6 * 3600e3).unref();
  })().catch((e) => { console.error('[master] arrêt :', e.message); process.exit(1); });
}
module.exports = { createApp, bootstrapAdmin, configFromEnv };
