'use strict';
const test = require('node:test');
const assert = require('node:assert');
const auth = require('../src/auth');
const { Pool } = require('pg');
const { migrate } = require('../src/db');
const { createApp, bootstrapAdmin } = require('../src/server');
const sous = require('../src/souscriptions');

// Faux Internet pour les abonnés : application Pain Doré en ligne, sa base raccordée ; Éternel Délice : base sans raccordement.
const FAKE = [];
async function fakeFetch(url, o = {}) {
  FAKE.push({ url, method: o.method || 'GET', body: o.body });
  if (url.includes('/rest/v1/rpc/syl_master_apercu')) {
    if (url.includes('okmlsacsrhbnainwxbqs')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ comptes: [{ nom: 'François', role: 'admin', derniere_connexion: new Date().toISOString() }, { nom: 'Awa', role: 'seller', derniere_connexion: null }], responsable: { nom: 'François', telephone: '620000000' }, saisies_total: 12, saisies_7j: 5, derniere_activite: new Date().toISOString() }) };
  }
  return { ok: true, status: 200 };
}
const cfg = { sessionSecret: 'x'.repeat(40), adminEmail: 'Owner@Test.com', adminPassword: 'MotDePasseSolide42', insecureCookies: true, linkSecret: 'L'.repeat(40), signupKey: 'S'.repeat(40), fetchFn: fakeFetch };
let server, base, pool; let cookie = '';

async function call(method, path, body, ck) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'master', cookie: ck ?? cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc && ck === undefined) cookie = sc.split(';')[0];
  return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
}

test.before(async () => {
  pool = new Pool({});
  await pool.query('drop sequence if exists master_invoice_seq');
  await pool.query('drop table if exists master_notifications, master_app_nonces, master_app_events, master_sub_reminders, master_sub_messages, master_sub_events, master_sub_payments, master_plans, master_signup_requests, master_subscribers, master_apps, master_sectors, master_charge_reminders, master_charges, master_reminders, master_payments, master_devices, master_licenses, master_clients, master_recovery_codes, master_audit_log, master_admins cascade');
  await migrate(pool);
  assert.equal(await bootstrapAdmin(pool, cfg), true);
  assert.equal(await bootstrapAdmin(pool, cfg), false, 'ne recrée pas un second administrateur');
  server = createApp(pool, cfg); await new Promise((r) => server.listen(0, r)); base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());

test('mots de passe : scrypt, politique de force', () => {
  const h = auth.hashPassword('MotDePasseSolide42');
  assert.ok(auth.verifyPassword('MotDePasseSolide42', h)); assert.ok(!auth.verifyPassword('autre', h));
  assert.ok(auth.passwordProblem('court')); assert.ok(auth.passwordProblem('tousenminuscules123')); assert.equal(auth.passwordProblem('MotDePasseSolide42'), null);
});
test('TOTP : vecteur de test RFC 6238 (SHA1)', () => {
  const secret = auth.base32(Buffer.from('12345678901234567890'));
  assert.equal(auth.totpAt(secret, Math.floor(59 / 30)), '287082');
  assert.equal(auth.totpAt(secret, Math.floor(1111111109 / 30)), '081804');
  assert.ok(auth.verifyTotp(secret, '287082', 59000)); assert.ok(!auth.verifyTotp(secret, '000000', 59000));
});
test('sessions signées : falsification et expiration refusées', () => {
  const t = auth.signSession({ aid: 1, exp: Date.now() + 1000 }, 's'.repeat(40));
  assert.ok(auth.readSession(t, 's'.repeat(40))); assert.equal(auth.readSession(t, 'z'.repeat(40)), null);
  assert.equal(auth.readSession(t.replace(/^./, 'A'), 's'.repeat(40)), null);
  assert.equal(auth.readSession(auth.signSession({ aid: 1, exp: Date.now() - 1 }, 's'.repeat(40)), 's'.repeat(40)), null);
});

test('API : rien sans connexion, rejet des requêtes d\'un autre site', async () => {
  assert.equal((await call('GET', '/api/me', undefined, '')).status, 401);
  assert.equal((await call('GET', '/api/audit', undefined, '')).status, 401);
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
  const r2 = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'master', origin: 'https://pirate.example' }, body: '{}' });
  assert.equal(r2.status, 403);
  assert.equal((await fetch(base + '/health')).status, 200);
  const ui = await fetch(base + '/'); assert.match(await ui.text(), /SYL MASTER ADMIN/); assert.equal(ui.headers.get('cache-control'), 'no-store');
});

test('parcours complet : mot de passe, activation 2FA, codes de secours, connexion avec code', async () => {
  let r = await call('POST', '/api/login', { email: 'owner@test.com', password: 'faux' }, '');
  assert.equal(r.status, 401);
  r = await call('POST', '/api/login', { email: 'owner@test.com', password: 'MotDePasseSolide42' });
  assert.equal(r.status, 200); assert.equal(r.json.next, 'enroll');
  assert.equal((await call('GET', '/api/me')).status, 401, 'pas d\'accès tant que la 2FA n\'est pas activée');
  const s = await call('GET', '/api/2fa/setup'); assert.match(s.json.uri, /^otpauth:\/\/totp\//); const secret = s.json.secret;
  assert.equal((await call('POST', '/api/2fa/confirm', { code: '000000' })).status, 401);
  const c = await call('POST', '/api/2fa/confirm', { code: auth.totpAt(secret, Math.floor(Date.now() / 30000)) });
  assert.equal(c.status, 200); assert.equal(c.json.codes.length, 8);
  const me = await call('GET', '/api/me'); assert.equal(me.json.email, 'owner@test.com');
  const audit = await call('GET', '/api/audit'); assert.ok(audit.json.some((l) => l.action === '2FA_ACTIVE'));
  await call('POST', '/api/logout', {}); cookie = '';
  // nouvelle connexion : mot de passe puis code
  r = await call('POST', '/api/login', { email: 'owner@test.com', password: 'MotDePasseSolide42' }); assert.equal(r.json.next, 'code');
  assert.equal((await call('POST', '/api/login/code', { code: '123456' })).status, 401);
  assert.equal((await call('POST', '/api/login/code', { code: auth.totpAt(secret, Math.floor(Date.now() / 30000)) })).status, 200);
  assert.equal((await call('GET', '/api/me')).status, 200);
  // code de secours : valable une seule fois
  cookie = ''; await call('POST', '/api/login', { email: 'owner@test.com', password: 'MotDePasseSolide42' });
  assert.equal((await call('POST', '/api/login/code', { code: c.json.codes[0] })).status, 200);
  cookie = ''; await call('POST', '/api/login', { email: 'owner@test.com', password: 'MotDePasseSolide42' });
  assert.equal((await call('POST', '/api/login/code', { code: c.json.codes[0] })).status, 401, 'code de secours déjà utilisé');
  // changement de mot de passe
  cookie = ''; await call('POST', '/api/login', { email: 'owner@test.com', password: 'MotDePasseSolide42' });
  await call('POST', '/api/login/code', { code: c.json.codes[1] });
  assert.equal((await call('POST', '/api/password', { current: 'faux', next: 'NouveauSolide4242' })).status, 401);
  assert.equal((await call('POST', '/api/password', { current: 'MotDePasseSolide42', next: 'court' })).status, 400);
  assert.equal((await call('POST', '/api/password', { current: 'MotDePasseSolide42', next: 'NouveauSolide4242' })).status, 200);
  cookie = '';
  assert.equal((await call('POST', '/api/login', { email: 'owner@test.com', password: 'MotDePasseSolide42' })).status, 401, 'ancien mot de passe refusé');
});

test('téléphone de confiance : remplace le code, jamais le mot de passe, annulé si le mot de passe change', async () => {
  const srv = createApp(pool, cfg); await new Promise((r) => srv.listen(0, r)); // serveur à part : compteur de tentatives neuf
  const url = 'http://127.0.0.1:' + srv.address().port;
  const post = async (path, body, ck = '') => {
    const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'master', cookie: ck }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null), cookies: r.headers.getSetCookie() };
  };
  const me = (ck) => fetch(url + '/api/me', { headers: { cookie: ck } }).then((r) => r.status);
  const creds = { email: 'owner@test.com', password: 'NouveauSolide4242' };
  const sec = (await pool.query('select totp_secret from master_admins')).rows[0].totp_secret;
  const code = () => auth.totpAt(sec, Math.floor(Date.now() / 30000));
  const pair = (c) => c.split(';')[0];

  let r = await post('/api/login', creds);
  const plain = await post('/api/login/code', { code: code() }, pair(r.cookies[0]));
  assert.equal(plain.cookies.length, 1, 'sans la case cochée, aucun cookie de confiance');

  r = await post('/api/login', creds);
  const ok = await post('/api/login/code', { code: code(), trust: true }, pair(r.cookies[0]));
  const trust = ok.cookies.find((c) => c.startsWith('master_trust='));
  assert.match(trust, /HttpOnly/); assert.match(trust, /Max-Age=2592000/);

  r = await post('/api/login', creds, pair(trust));
  assert.equal(r.json.next, 'ok'); assert.equal(await me(pair(r.cookies[0])), 200);
  assert.equal((await post('/api/login', { ...creds, password: 'faux' }, pair(trust))).status, 401);
  assert.equal(await me(pair(trust).replace('master_trust', 'master_session')), 401, 'ne sert pas de session');
  assert.equal((await post('/api/login', creds, pair(trust) + 'x')).json.next, 'code', 'cookie falsifié');

  const old = (await pool.query('select password_hash from master_admins')).rows[0].password_hash;
  await pool.query('update master_admins set password_hash=$1', [auth.hashPassword(creds.password)]);
  assert.equal((await post('/api/login', creds, pair(trust))).json.next, 'code', 'mot de passe changé');
  await pool.query('update master_admins set password_hash=$1', [old]);
  srv.close();
});

test('verrouillage après 5 mots de passe faux', async () => {
  cookie = '';
  await pool.query("update master_admins set failed_logins=0, locked_until=null where email='owner@test.com' returning id");
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/login', { email: 'owner@test.com', password: 'mauvais' + i })).status, 401);
  const r = await call('POST', '/api/login', { email: 'owner@test.com', password: 'NouveauSolide4242' });
  assert.equal(r.status, 423, 'même le bon mot de passe est refusé pendant le verrouillage');
  const a = await pool.query("select count(*)::int as n from master_audit_log where action='LOGIN_BLOQUE'"); assert.ok(a.rows[0].n >= 1);
});

// ---------- étape 2 : clients, licences, activation ----------
async function pub(method, path, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
test('clients et licences : création, activation unique, jeton signé, suspension, révocation', async () => {
  const a = (await pool.query("select id from master_admins where email='owner@test.com'")).rows[0];
  cookie = 'master_session=' + auth.signSession({ aid: a.id, stage: 'ok', exp: Date.now() + 600000 }, cfg.sessionSecret);
  assert.equal((await call('POST', '/api/clients', { name: '  ' })).status, 400);
  // Tableau de bord : activité réelle sur la période et indicateurs de base de données
  const actv = await call('GET', '/api/activity?days=7'); assert.equal(actv.status, 200); assert.equal(actv.json.length, 7);
  assert.ok(actv.json.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day) && Number.isInteger(r.licenses) && Number.isInteger(r.mails) && Number.isInteger(r.reports)));
  const ov = await call('GET', '/api/overview'); assert.equal(ov.status, 200); assert.ok(ov.json.dbMb > 0);
  const cl = await call('POST', '/api/clients', { name: 'Transports Diallo', country: 'Guinée', brandColor: '#1a7f37', email: 'a@b.c' });
  assert.equal(cl.status, 200);
  assert.equal((await call('POST', `/api/clients/${cl.json.id}/folder`, { folder: 'Transport', subfolder: 'Conakry' })).status, 200, 'classement en dossier');
  assert.equal((await call('POST', '/api/clients/999999/folder', { folder: 'X' })).status, 404);
  const gl = await call('GET', '/api/global?from=2020-01-01&folder=Transport'); assert.equal(gl.status, 200); assert.ok(gl.json.some((r) => r.id === cl.json.id && r.reports === 0 && r.devices === 0), 'rapports globaux');
  const fl = (await call('GET', '/api/clients')).json.find((x) => x.id === cl.json.id); assert.equal(fl.folder, 'Transport'); assert.equal(fl.subfolder, 'Conakry');
  assert.equal((await call('POST', `/api/clients/${cl.json.id}/licenses`, { permanent: false })).status, 400, 'date requise');
  assert.equal((await call('POST', `/api/clients/${cl.json.id}/licenses`, { expiresAt: '2001-01-01' })).status, 400, 'date passée refusée');
  const lic = await call('POST', `/api/clients/${cl.json.id}/licenses`, { expiresAt: new Date(Date.now() + 86400000 * 30).toISOString(), maxDevices: 20 });
  assert.equal(lic.status, 200); assert.match(lic.json.code, /^SYLL-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const stored = (await pool.query('select code_hash, code_hint from master_licenses where id=$1', [lic.json.id])).rows[0];
  assert.ok(!JSON.stringify(stored).includes(lic.json.code), 'le code n\'est jamais stocké en clair');
  // la liste n'expose jamais le code
  const list = await call('GET', '/api/clients'); assert.ok(!JSON.stringify(list.json).includes(lic.json.code));
  // activation : mauvais code, puis bon code
  assert.equal((await pub('POST', '/v1/activate', { code: 'SYLL-AAAAA-AAAAA-AAAAA-AAAAA', instanceId: 'instance-0001' })).status, 404);
  assert.equal((await pub('POST', '/v1/activate', { code: lic.json.code })).status, 400);
  const lower = lic.json.code.toLowerCase().replace(/-/g, ' ');
  const act = await pub('POST', '/v1/activate', { code: lower, instanceId: 'instance-0001', appVersion: '39' });
  assert.equal(act.status, 200); assert.ok(act.json.instanceKey && act.json.licenseId);
  const pk = (await pub('GET', '/v1/public-key')).json.publicKey;
  const lt = require('../src/license');
  const tok = lt.verifyToken(act.json.token, pk); assert.ok(tok); assert.equal(tok.status, 'ACTIVE'); assert.equal(tok.brand.name, 'Transports Diallo'); assert.equal(tok.maxDevices, 20);
  assert.equal(lt.verifyToken(act.json.token.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')), pk), null, 'jeton falsifié refusé');
  // réutilisation du code : refusée
  assert.equal((await pub('POST', '/v1/activate', { code: lic.json.code, instanceId: 'instance-0002' })).status, 409);
  assert.equal((await pub('POST', '/v1/activate', { code: lic.json.code, instanceId: 'instance-0001' })).status, 409);
  // contrôle périodique
  const chk = { licenseId: act.json.licenseId, instanceKey: act.json.instanceKey, instanceId: 'instance-0001' };
  let r = await pub('POST', '/v1/check', chk); assert.equal(r.status, 200); assert.equal(r.json.status, 'ACTIVE');
  assert.equal((await pub('POST', '/v1/check', { ...chk, instanceKey: 'faux' })).status, 401);
  assert.equal((await pub('POST', '/v1/check', { ...chk, instanceId: 'instance-0002' })).status, 401);
  // suspension (motif obligatoire) puis rétablissement
  assert.equal((await call('POST', `/api/licenses/${lic.json.id}/action`, { action: 'suspend' })).status, 400);
  assert.equal((await call('POST', `/api/licenses/${lic.json.id}/action`, { action: 'suspend', reason: 'impayé' })).status, 200);
  r = await pub('POST', '/v1/check', chk); assert.equal(r.json.status, 'SUSPENDED'); assert.equal(lt.verifyToken(r.json.token, pk).status, 'SUSPENDED');
  assert.equal((await call('POST', `/api/licenses/${lic.json.id}/action`, { action: 'reactivate' })).status, 200);
  assert.equal((await pub('POST', '/v1/check', chk)).json.status, 'ACTIVE');
  // expiration calculée
  await pool.query("update master_licenses set expires_at = now() - interval '1 day' where id=$1 returning id", [lic.json.id]);
  assert.equal((await pub('POST', '/v1/check', chk)).json.status, 'EXPIRED');
  await pool.query("update master_licenses set expires_at = now() + interval '5 day' where id=$1 returning id", [lic.json.id]);
  // nouveau code : l'ancienne installation n'est plus reconnue
  const nc = await call('POST', `/api/licenses/${lic.json.id}/action`, { action: 'newcode' }); assert.equal(nc.status, 200); assert.notEqual(nc.json.code, lic.json.code);
  assert.equal((await pub('POST', '/v1/check', chk)).status, 401);
  assert.equal((await pub('POST', '/v1/activate', { code: nc.json.code, instanceId: 'instance-0003' })).status, 200);
  // révocation définitive
  assert.equal((await call('POST', `/api/licenses/${lic.json.id}/action`, { action: 'revoke', reason: 'fin de contrat' })).status, 200);
  assert.equal((await call('POST', `/api/licenses/${lic.json.id}/action`, { action: 'reactivate' })).status, 400);
  assert.equal((await call('POST', `/api/licenses/${lic.json.id}/action`, { action: 'newcode' })).status, 400);
  // licence permanente : jamais expirée
  const perm = await call('POST', `/api/clients/${cl.json.id}/licenses`, { permanent: true });
  assert.equal(perm.status, 200);
  const act2 = await pub('POST', '/v1/activate', { code: perm.json.code, instanceId: 'instance-0009' });
  assert.equal(lt.verifyToken(act2.json.token, pk).permanent, true);
  // tout est tracé, et l'API d'administration reste fermée sans session
  const au = await call('GET', '/api/audit'); for (const k of ['CLIENT_CREE', 'LICENCE_CREEE', 'LICENCE_ACTIVEE', 'LICENCE_SUSPENDUE', 'LICENCE_REVOQUEE', 'ACTIVATION_REFUSEE']) assert.ok(au.json.some((l) => l.action === k), k);
  assert.equal((await call('GET', '/api/clients', undefined, '')).status, 401);
  assert.equal((await call('POST', '/api/licenses/1/action', { action: 'revoke', reason: 'x' }, '')).status, 401);
});

// ---------- étape 3 : PWA, suppression, prolongation, appareils, export, réinitialisation ----------
test('PWA : manifest, service worker, icônes', async () => {
  const m = await fetch(base + '/manifest.json'); const j = await m.json();
  assert.equal(j.name, 'SYL MASTER ADMIN'); assert.equal(j.display, 'standalone'); assert.equal(j.theme_color, '#163A5F');
  assert.deepEqual(j.icons.map((i) => i.sizes).filter((v, i, a) => a.indexOf(v) === i), ['192x192', '512x512']);
  assert.equal((await fetch(base + '/sw.js')).headers.get('content-type').split(';')[0], 'application/javascript');
  for (const n of [192, 512]) { const r = await fetch(base + `/icon-${n}.png`); assert.equal(r.headers.get('content-type'), 'image/png'); assert.equal(Buffer.from(await r.arrayBuffer()).slice(1, 4).toString(), 'PNG'); }
});
test('suppression, prolongation, appareils, export CSV, réinitialisation', async () => {
  const a = (await pool.query("select id from master_admins where email='owner@test.com'")).rows[0];
  cookie = 'master_session=' + auth.signSession({ aid: a.id, stage: 'ok', exp: Date.now() + 600000 }, cfg.sessionSecret);
  const cl = await call('POST', '/api/clients', { name: '=Client Test' });
  const l1 = await call('POST', `/api/clients/${cl.json.id}/licenses`, { expiresAt: new Date(Date.now() + 864e5 * 40).toISOString().slice(0, 10), maxDevices: 5 });
  assert.equal(l1.status, 200);
  const exp = (await pool.query('select expires_at from master_licenses where id=$1', [l1.json.id])).rows[0].expires_at; assert.match(new Date(exp).toISOString(), /T23:59:59/);
  // une licence en attente ne se supprime pas ; un client avec licence active non plus
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/delete`, {})).status, 400);
  const act = await pub('POST', '/v1/activate', { code: l1.json.code, instanceId: 'instance-abcd1' }); assert.equal(act.status, 200);
  assert.equal((await call('POST', `/api/clients/${cl.json.id}/delete`, {})).status, 400, 'licence active : révoquer d\'abord');
  // prolongation + nombre d'appareils
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/extend`, { expiresAt: '2001-01-01' })).status, 400);
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/extend`, { expiresAt: new Date(Date.now() + 864e5 * 400).toISOString().slice(0, 10), maxDevices: 9 })).status, 200);
  assert.equal((await pool.query('select max_devices from master_licenses where id=$1', [l1.json.id])).rows[0].max_devices, 9);
  // appareils remontés, blocage, déconnexion
  const chk = { licenseId: act.json.licenseId, instanceKey: act.json.instanceKey, instanceId: 'instance-abcd1', devices: [{ id: 'tel-1', name: 'Téléphone Mamadou', lastSeenAt: new Date().toISOString() }] };
  let r = await pub('POST', '/v1/check', chk); assert.equal(r.status, 200); assert.deepEqual(r.json.blockedDevices, []);
  let ds = await call('GET', `/api/licenses/${l1.json.id}/devices`); assert.equal(ds.json.length, 1); assert.equal(ds.json[0].name, 'Téléphone Mamadou');
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/devices/action`, { deviceId: 'tel-1', action: 'block' })).status, 200);
  assert.deepEqual((await pub('POST', '/v1/check', chk)).json.blockedDevices, ['tel-1']);
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/devices/action`, { deviceId: 'tel-1', action: 'unblock' })).status, 200);
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/devices/action`, { deviceId: 'tel-1', action: 'disconnect' })).status, 200);
  assert.deepEqual((await pub('POST', '/v1/check', { ...chk, devices: undefined })).json.disconnectDevices, ['tel-1']);
  assert.deepEqual((await pub('POST', '/v1/check', { ...chk, devices: undefined })).json.disconnectDevices, [], 'ordre de déconnexion donné une seule fois');
  // export CSV : protégé, sans code complet, formule neutralisée
  assert.equal((await fetch(base + '/api/export/licenses.csv')).status, 401);
  const csv = await (await fetch(base + '/api/export/clients.csv', { headers: { cookie } })).text(); assert.match(csv, /"'=Client Test"/);
  const csv2 = await (await fetch(base + '/api/export/licenses.csv', { headers: { cookie } })).text(); assert.ok(!csv2.includes(l1.json.code)); assert.match(csv2, /Active/);
  // révocation puis suppression de la licence ; l'installation n'est plus reconnue
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/action`, { action: 'revoke', reason: 'test' })).status, 200);
  assert.equal((await call('POST', `/api/licenses/${l1.json.id}/delete`, {})).status, 200);
  assert.equal((await pub('POST', '/v1/check', chk)).status, 401);
  // suppression du client (cascade)
  const l2 = await call('POST', `/api/clients/${cl.json.id}/licenses`, { permanent: true });
  const d = await call('POST', `/api/clients/${cl.json.id}/delete`, {}); assert.equal(d.status, 200); assert.equal(d.json.licenses, 1);
  assert.equal((await pool.query('select count(*)::int as n from master_licenses where id=$1', [l2.json.id])).rows[0].n, 0);
  // réinitialisation : mot + code 2FA obligatoires, audit conservé
  await call('POST', '/api/clients', { name: 'A supprimer' });
  assert.equal((await call('POST', '/api/reset', { word: 'supprimer', code: '000000' })).status, 400);
  assert.equal((await call('POST', '/api/reset', { word: 'SUPPRIMER', code: '000000' })).status, 401);
  const sec = (await pool.query('select totp_secret from master_admins where id=$1', [a.id])).rows[0].totp_secret;
  const rs = await call('POST', '/api/reset', { word: 'SUPPRIMER', code: auth.totpAt(sec, Math.floor(Date.now() / 30000)) }); assert.equal(rs.status, 200);
  assert.equal((await call('GET', '/api/clients')).json.length, 0);
  const au = await call('GET', '/api/audit'); for (const k of ['LICENCE_SUPPRIMEE', 'CLIENT_SUPPRIME', 'LICENCE_PROLONGEE', 'REINIT_TEST', 'APPAREIL_BLOCK', 'EXPORT_CSV']) assert.ok(au.json.some((x) => x.action === k), k);
});
test('session glissante de 15 minutes', async () => {
  const a = (await pool.query("select id from master_admins where email='owner@test.com'")).rows[0];
  const ck = 'master_session=' + auth.signSession({ aid: a.id, stage: 'ok', exp: Date.now() + 600000 }, cfg.sessionSecret);
  const r = await fetch(base + '/api/me', { headers: { cookie: ck } }); const sc = r.headers.get('set-cookie'); assert.match(sc, /Max-Age=900/);
});
test('liaison BARAKA : résumé, déblocage et mot de passe provisoire via la clé, rien sans configuration', async () => {
  const a = (await pool.query("select id from master_admins where email='owner@test.com'")).rows[0];
  const ck = 'master_session=' + auth.signSession({ aid: a.id, stage: 'ok', exp: Date.now() + 600000 }, cfg.sessionSecret);
  delete process.env.BARAKA_URL; delete process.env.BARAKA_LINK_KEY;
  assert.equal((await call('GET', '/api/baraka/summary', undefined, ck)).status, 503, 'non configuré');
  const seen = [];
  const fake = require('http').createServer((rq, rs) => {
    seen.push([rq.method, rq.url, rq.headers['x-link-key']]);
    rs.setHeader('content-type', 'application/json');
    if (rq.headers['x-link-key'] !== 'cle-de-test') { rs.statusCode = 404; return rs.end('{"error":"Introuvable"}'); }
    if (rq.url.endsWith('/summary')) return rs.end('{"comptes":3,"verrouilles":1}');
    if (rq.url.endsWith('/users')) return rs.end('[{"id":"11111111-1111-1111-1111-111111111111","full_name":"Test","role":"livreur"}]');
    if (rq.url.endsWith('/unlock') || rq.url.endsWith('/block')) return rs.end('{"ok":true,"nom":"Test"}');
    return rs.end('{"ok":true,"nom":"Test","login":"620","temp_password":"ABCD2345","expires_hours":24}');
  });
  await new Promise((r) => fake.listen(0, r));
  process.env.BARAKA_URL = 'http://127.0.0.1:' + fake.address().port; process.env.BARAKA_LINK_KEY = 'cle-de-test';
  assert.equal((await call('GET', '/api/baraka/summary', undefined, '')).status, 401, 'connexion obligatoire');
  const sm = await call('GET', '/api/baraka/summary', undefined, ck); assert.equal(sm.status, 200); assert.equal(sm.json.comptes, 3);
  assert.equal((await call('GET', '/api/baraka/users', undefined, ck)).json.length, 1);
  const id = '11111111-1111-1111-1111-111111111111';
  assert.equal((await call('POST', `/api/baraka/users/${id}/unlock`, {}, ck)).json.ok, true);
  assert.equal((await call('POST', `/api/baraka/users/${id}/block`, {}, ck)).json.ok, true);
  assert.equal((await call('POST', `/api/baraka/users/${id}/reset-password`, {}, ck)).json.temp_password, 'ABCD2345');
  assert.equal((await call('POST', '/api/baraka/users/pas-un-id/unlock', {}, ck)).status, 404, 'identifiant invalide refusé');
  assert.ok(seen.every((x) => x[2] === 'cle-de-test'));
  const au = await call('GET', '/api/audit', undefined, ck); for (const k of ['BARAKA_DEBLOCAGE', 'BARAKA_BLOCAGE', 'BARAKA_NOUVEAU_MDP']) assert.ok(au.json.some((x) => x.action === k), k);
  process.env.BARAKA_LINK_KEY = 'mauvaise'; assert.equal((await call('GET', '/api/baraka/summary', undefined, ck)).status, 502, 'clé refusée par BARAKA');
  fake.close();
});

test('version de l\'écran : publique, stable, et injectée dans la page', async () => {
  const a = await (await fetch(base + '/api/version')).json(); assert.match(a.build, /^[0-9a-f]{10}$/);
  const html = await (await fetch(base + '/')).text(); assert.ok(html.includes("const BUILD = '" + a.build + "'"), 'la page connaît sa version');
});

test('finance : échéancier, confirmation manuelle, renouvellement, rappels sans doublon', async () => {
  const fin = require('../src/finance');
  const a = (await pool.query("select id from master_admins where email='owner@test.com'")).rows[0];
  const ck = 'master_session=' + auth.signSession({ aid: a.id, stage: 'ok', exp: Date.now() + 600000 }, cfg.sessionSecret);
  assert.equal((await call('GET', '/api/finance/schedule', undefined, '')).status, 401, 'rien sans connexion');
  const cl = await call('POST', '/api/clients', { name: 'Entreprise Finance' }, ck);
  const exp0 = new Date(Date.now() + 864e5 * 10).toISOString().slice(0, 10);
  const lic = await call('POST', `/api/clients/${cl.json.id}/licenses`, { expiresAt: exp0, maxDevices: 5 }, ck); assert.equal(lic.status, 200);
  const id = lic.json.id || lic.json.licenseId || (await pool.query('select max(id) as id from master_licenses')).rows[0].id;
  const due = fin.ymd(new Date(Date.now() + 864e5 * 5));
  assert.equal((await call('POST', `/api/licenses/${id}/billing`, { frequency: 'HEBDO', amount: 100, firstDue: due }, ck)).status, 400);
  assert.equal((await call('POST', `/api/licenses/${id}/billing`, { frequency: 'MENSUEL', amount: 0, firstDue: due }, ck)).status, 400);
  assert.equal((await call('POST', `/api/licenses/${id}/billing`, { frequency: 'MENSUEL', amount: 500000, currency: 'GNF', toleranceDays: 15, firstDue: due }, ck)).status, 200);
  let sc = (await call('GET', '/api/finance/schedule', undefined, ck)).json;
  assert.equal(sc.items.filter((x) => x.license_id == id).length, 12);
  assert.equal(sc.totaux.attendu, 12 * 500000); assert.equal(sc.totaux.recu_mois, 0, 'rien n\'est reçu tant que le Master Admin n\'a pas confirmé');
  // rappel : une seule fois par étape, et seulement s'il a été réellement envoyé
  const sentLog = []; const fake = async (k, t) => { sentLog.push(k); return { sent: ['ntfy'] }; };
  const r1 = await fin.runReminders(pool, fake); assert.equal(r1.sent, 1);
  const r2 = await fin.runReminders(pool, fake); assert.equal(r2.sent, 0, 'pas de doublon');
  const none = await fin.runReminders(pool, async () => ({ sent: [], skipped: 'no-channel' }), new Date(Date.now() + 864e5 * 20)); assert.equal(none.sent, 0, 'non envoyé = non enregistré');
  // confirmation : méthode obligatoire, puis renouvellement de la période payée
  const first = sc.items.find((x) => x.license_id == id);
  assert.equal((await call('POST', `/api/payments/${first.id}/confirm`, {}, ck)).status, 400);
  const c = await call('POST', `/api/payments/${first.id}/confirm`, { method: 'Orange Money', reference: 'OM123' }, ck); assert.equal(c.status, 200);
  assert.equal(c.json.expiresAt.slice(0, 10), fin.ymd(fin.addMonths(new Date(exp0 + 'T23:59:59Z'), 1)));
  assert.equal((await call('POST', `/api/payments/${first.id}/confirm`, { method: 'x' }, ck)).status, 404, 'déjà confirmée');
  sc = (await call('GET', '/api/finance/schedule', undefined, ck)).json;
  assert.equal(sc.totaux.recu_mois, 500000);
  const log = (await call('GET', '/api/audit', undefined, ck)).json; assert.ok(log.some((x) => x.action === 'PAIEMENT_CONFIRME'));
});
test('finance : calcul des états et des étapes de rappel', () => {
  const fin = require('../src/finance'); const now = new Date('2026-11-10T10:00:00Z');
  assert.equal(fin.etat('2026-12-30', 15, now), 'a_venir'); assert.equal(fin.etat('2026-11-15', 15, now), 'proche'); assert.equal(fin.etat('2026-11-10', 15, now), 'jour_j');
  assert.equal(fin.etat('2026-11-01', 15, now), 'tolerance'); assert.equal(fin.etat('2026-10-01', 15, now), 'hors_tolerance');
  assert.equal(fin.stepFor(40), null); assert.equal(fin.stepFor(20)[1], 'J-30'); assert.equal(fin.stepFor(0)[1], 'J'); assert.equal(fin.stepFor(-3)[1], 'J+1'); assert.equal(fin.stepFor(-90)[1], 'J+60');
  assert.deepEqual(fin.dueDates('2026-01-31', 'SEMESTRIEL'), ['2026-01-31', '2026-07-31', '2027-01-31', '2027-07-31']);
});

test('contrat à durée fixe : la fin de licence reste celle du contrat, même après des paiements mensuels', async () => {
  const fin = require('../src/finance');
  const a = (await pool.query("select id from master_admins where email='owner@test.com'")).rows[0];
  const ck = 'master_session=' + auth.signSession({ aid: a.id, stage: 'ok', exp: Date.now() + 600000 }, cfg.sessionSecret);
  const cl = await call('POST', '/api/clients', { name: 'Contrat 12 mois' }, ck);
  await call('POST', `/api/clients/${cl.json.id}/licenses`, { expiresAt: '2027-01-15', maxDevices: 3 }, ck);
  const id = (await pool.query('select max(id) as id from master_licenses')).rows[0].id;
  assert.equal((await call('POST', `/api/licenses/${id}/billing`, { frequency: 'MENSUEL', amount: 1000, firstDue: fin.ymd(new Date()), contractMonths: 99 }, ck)).status, 400);
  assert.equal((await call('POST', `/api/licenses/${id}/billing`, { frequency: 'MENSUEL', amount: 1000, firstDue: fin.ymd(new Date()), contractMonths: 12, contractStart: '2026-11-01' }, ck)).status, 200);
  let row = (await pool.query('select contract_months, expires_at::text as e from master_licenses where id=$1', [id])).rows[0];
  assert.equal(row.contract_months, 12); assert.match(row.e, /^2027-11-01/);
  const pay = (await pool.query("select id from master_payments where license_id=$1 order by due_date limit 1", [id])).rows[0];
  assert.equal((await call('POST', `/api/payments/${pay.id}/confirm`, { method: 'Espèces' }, ck)).status, 200);
  row = (await pool.query('select expires_at::text as e from master_licenses where id=$1', [id])).rows[0];
  assert.match(row.e, /^2027-11-01/, 'un paiement mensuel ne prolonge pas un contrat de 12 mois');
  const sc = (await call('GET', '/api/finance/schedule', undefined, ck)).json;
  assert.ok(sc.contrats.some((c) => c.license_id == id && c.contract_months === 12));
});
test('charges techniques : alerte 7 jours avant, une seule fois, avance après paiement', async () => {
  const fin = require('../src/finance');
  const a = (await pool.query("select id from master_admins where email='owner@test.com'")).rows[0];
  const ck = 'master_session=' + auth.signSession({ aid: a.id, stage: 'ok', exp: Date.now() + 600000 }, cfg.sessionSecret);
  assert.equal((await call('POST', '/api/charges', { name: '' }, ck)).status, 400);
  const due = fin.ymd(new Date(Date.now() + 864e5 * 6));
  const r = await call('POST', '/api/charges', { name: 'Render', provider: 'Render', amount: 7000, currency: 'USD', frequency: 'MENSUEL', nextDue: due, remindDays: 7 }, ck); assert.equal(r.status, 200);
  const logs = []; const fake = async (k, t) => { logs.push(t); return { sent: ['ntfy'] }; };
  assert.equal((await fin.runChargeReminders(pool, fake)).sent, 1); assert.match(logs[0], /ABONNEMENT À RENOUVELER — Render — J-7/);
  assert.equal((await fin.runChargeReminders(pool, fake)).sent, 0, 'pas de doublon');
  assert.equal((await fin.runChargeReminders(pool, async () => ({ sent: [] }), new Date(Date.now() + 864e5 * 5))).sent, 0, 'non envoyé = non enregistré');
  assert.equal((await fin.runChargeReminders(pool, fake, new Date(Date.now() + 864e5 * 5.5))).sent, 1, "J-1 : nouvelle étape, nouvelle alerte");
  const p = await call('POST', `/api/charges/${r.json.id}/paid`, {}, ck); assert.equal(p.status, 200); assert.equal(p.json.nextDue, fin.ymd(fin.addMonths(new Date(due + 'T12:00:00Z'), 1)));
  const l = (await call('GET', '/api/charges', undefined, ck)).json; assert.equal(l.find((c) => c.id === r.json.id).etat, 'a_venir');
  assert.equal(fin.chargeStep(10, 7), null); assert.equal(fin.chargeStep(7, 7), 7); assert.equal(fin.chargeStep(0, 7), 0); assert.equal(fin.chargeStep(-2, 7), -1);
});

test('Mes abonnés : Pain Doré et Éternel Délice raccordés en lecture seule, fiche, abonnement, inscription automatique', async () => {
  assert.equal((await call('GET', '/api/abonnes', undefined, '')).status, 401, 'réservé au propriétaire connecté');
  let r = await call('GET', '/api/abonnes?frais=1'); assert.equal(r.status, 200);
  const noms = r.json.map((a) => a.nom).sort(); assert.deepStrictEqual(noms, ['Pain Doré', 'Éternel Délice'].sort());
  const pd = r.json.find((a) => a.slug === 'pain-dore'), ed = r.json.find((a) => a.slug === 'eternel-delice');
  assert.equal(pd.technique.raccorde, true); assert.equal(pd.nbComptes, 2); assert.equal(pd.responsable.nom, 'François'); assert.equal(pd.responsable.source, 'base'); assert.equal(pd.saisies7j, 5);
  assert.equal(ed.technique.raccorde, false); assert.equal(ed.nbComptes, null); assert.ok(ed.alertes.some((x) => /raccordement/i.test(x.action)));
  // la clé envoyée est celle du client (jamais la même d'un client à l'autre) et le Master n'appelle que la fonction de lecture
  const rpc = FAKE.filter((f) => f.url.includes('/rpc/'));
  assert.ok(rpc.every((f) => f.method === 'POST' && /\/rest\/v1\/rpc\/syl_master_apercu$/.test(f.url)));
  const keys = new Set(rpc.map((f) => JSON.parse(f.body).p_cle)); assert.equal(keys.size, 2);
  // fiche + code de raccordement (seulement l'empreinte de la clé, jamais la clé)
  r = await call('GET', '/api/abonnes/' + ed.id); assert.equal(r.json.nom, 'Éternel Délice');
  r = await call('GET', '/api/abonnes/' + ed.id + '/raccordement'); assert.equal(r.status, 200);
  assert.match(r.json.sql, /create or replace function public\.syl_master_apercu/); assert.ok(![...keys].some((k) => r.json.sql.includes(k)), 'la clé ne figure pas dans le code');
  assert.doesNotMatch(r.json.sql, /\b(insert|update|delete|drop table|alter table)\b/i);
  // fiche modifiable (pas l'état ni les dates : ils viennent de l'essai et des paiements confirmés)
  r = await call('POST', '/api/abonnes/' + ed.id, { statut: 'ACTIF', fin: '2099-01-01', ville: 'Conakry', email: 'pas-un-mail' }); assert.equal(r.status, 400);
  r = await call('POST', '/api/abonnes/' + ed.id, { statut: 'ACTIF', fin: '2099-01-01', ville: 'Conakry', email: 'client@exemple.gn' }); assert.equal(r.status, 200);
  r = await call('GET', '/api/abonnes/' + ed.id); assert.notEqual(r.json.abonnement.statut, 'ACTIF', 'impossible d’activer sans paiement'); assert.equal(r.json.ville, 'Conakry'); assert.equal(r.json.email, 'client@exemple.gn');
  // inscription automatique : clé obligatoire, puis le nouvel abonné apparaît seul dans la liste
  const ins = (h, b) => fetch(base + '/v1/abonnes/inscription', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
  assert.equal((await ins({}, { nom: 'Boutique Test', app: 'https://boutique.example/' })).status, 401);
  assert.equal((await ins({ 'x-inscription-key': 'S'.repeat(40) }, { nom: 'Sans adresse' })).status, 400);
  const ok = await ins({ 'x-inscription-key': 'S'.repeat(40) }, { nom: 'Boutique Test', type: 'Boutique', app: 'https://boutique.example/', paiement: true });
  assert.equal(ok.status, 200); assert.match((await ok.json()).raccordement, /syl_master_apercu/);
  assert.equal((await ins({ 'x-inscription-key': 'S'.repeat(40) }, { nom: 'Boutique Test', app: 'https://boutique.example/' })).status, 409, 'pas de doublon');
  r = await call('GET', '/api/abonnes'); const bt = r.json.find((a) => a.nom === 'Boutique Test'); assert.ok(bt); assert.equal(bt.abonnement.statut, 'ESSAI', 'essai de 14 jours ouvert, jamais actif sans paiement confirmé'); assert.equal(bt.source, 'PAIEMENT');
  assert.equal(bt.abonnement.essaiFin, sous.plusDays(sous.today(), 13));
});

test('Catalogue : activité puis catégorie, grille en brouillon, calcul automatique, page des offres, demandes', async () => {
  let c = (await call('GET', '/api/catalogue')).json;
  const S = (code) => c.secteurs.find((x) => x.code === code);
  assert.equal(c.secteurs.length, 9); assert.ok(c.secteurs.every((x) => !x.valide), 'grille en brouillon');
  assert.deepStrictEqual(c.activites.map((a) => a.libelle), ['Boulangerie et pâtisserie', 'Boutiques', 'Dépôts et magasins', 'Restauration', 'Logistique et transport', 'Sociétés minières']);
  assert.deepStrictEqual(c.activites.find((a) => a.code === 'DEPOT').categories.map((x) => x.mensuel), [200000, 350000]);
  assert.deepStrictEqual(S('DEPOT_PETIT').durees.map((d) => d.prix), [200000, 600000, 1080000, 2040000]);
  assert.deepStrictEqual(S('DEPOT_GRAND').durees.map((d) => d.prix), [350000, 1050000, 1890000, 3570000]);
  assert.deepStrictEqual(S('BOULANGERIE').durees.map((d) => d.prix), [380000, 1140000, 2052000, 3876000]);
  assert.deepStrictEqual(S('BOULANGERIE_EN_LIGNE').durees.map((d) => d.prix), [480000, 1440000, 2592000, 4896000]);
  assert.equal(S('HABILLEMENT').mensuel, 300000); assert.equal(S('TELEPHONES').mensuel, 350000); assert.equal(S('RESTAURANT').mensuel, 480000);
  assert.equal(S('LOGISTIQUE').statut, 'À partir de'); assert.equal(S('MINIER').statut, 'Sur devis'); assert.equal(S('MINIER').durees.length, 0);
  // public : rien de non validé ; page des offres servie
  let pub = await (await fetch(base + '/v1/catalogue')).json(); assert.equal(pub.activites.length, 0);
  const off = await fetch(base + '/offres'); assert.equal(off.status, 200); assert.match(await off.text(), /Votre activité/);
  let d = await fetch(base + '/v1/demande', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ categorie: 'DEPOT_PETIT', duree: '1M', nom: 'Dépôt X', telephone: '620000000' }) });
  assert.equal(d.status, 409, 'aucune demande sur une offre non validée');
  // modification réservée au propriétaire, contrôlée
  assert.equal((await call('POST', '/api/catalogue/secteur', { code: 'DEPOT_PETIT', prix: 1 }, '')).status, 401);
  assert.equal((await call('POST', '/api/catalogue/secteur', { code: 'DEPOT_PETIT', prix: -5 })).status, 400);
  assert.equal((await call('POST', '/api/catalogue/duree', { code: '6M', remise: 60 })).status, 400);
  // nouvelle catégorie dans une activité existante : brouillon
  let r = await call('POST', '/api/catalogue/categorie', { activite_libelle: 'dépôts et magasins', libelle: 'Quincaillerie', prix: '250 000' }); assert.equal(r.status, 200);
  c = (await call('GET', '/api/catalogue')).json; const q = c.activites.find((a) => a.code === 'DEPOT').categories.find((x) => x.libelle === 'Quincaillerie');
  assert.ok(q); assert.equal(q.valide, false); assert.equal(q.durees[3].prix, 2550000);
  assert.equal((await call('POST', '/api/catalogue/categorie', { activite_libelle: 'Dépôts et magasins', libelle: 'Quincaillerie', prix: 1 })).status, 409);
  // les clients existants n'ont aucun tarif appliqué
  const subs = (await call('GET', '/api/abonnes')).json;
  for (const slug of ['pain-dore', 'eternel-delice']) { const a = (await call('GET', '/api/abonnes/' + subs.find((x) => x.slug === slug).id)).json; assert.equal(a.tarif.mensuel, null); assert.equal(a.abonnement.secteur, null); }
});

test('Abonnements : essai 14 jours, tarif du secteur validé, paiement confirmé seulement, facture, rappels, arrêt, impayés', async () => {
  const bt = (await call('GET', '/api/abonnes')).json.find((a) => a.nom === 'Boutique Test');
  const essaiFin = bt.abonnement.essaiFin;
  // sans secteur : aucun paiement possible
  let r = await call('POST', '/api/abonnes/' + bt.id + '/paiements', { formule: '1M', reference: 'X' }); assert.equal(r.status, 409); assert.match(r.json.error, /secteur/);
  assert.equal((await call('POST', '/api/abonnes/' + bt.id, { secteur: 'INCONNU' })).status, 400);
  assert.equal((await call('POST', '/api/abonnes/' + bt.id, { secteur: 'TELEPHONES' })).status, 200);
  r = await call('POST', '/api/abonnes/' + bt.id + '/paiements', { formule: '1M', reference: 'X' }); assert.equal(r.status, 409); assert.match(r.json.error, /pas encore validée/);
  // validation de la grille par le propriétaire
  assert.equal((await call('POST', '/api/catalogue/valider', { valide: true })).status, 200);
  const pub = await (await fetch(base + '/v1/catalogue')).json();
  const pc = (code) => pub.activites.flatMap((a) => a.categories).find((x) => x.code === code);
  assert.equal(pc('BOULANGERIE_EN_LIGNE').durees.find((d) => d.code === '12M').prix, 4896000); assert.equal(pc('MINIER').mensuel, null);
  // demande d'un prospect : prix recalculé par le serveur, choix conservé, rien d'activé
  const dem = async (body) => fetch(base + '/v1/demande', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.9' }, body: JSON.stringify(body) });
  let dr = await dem({ categorie: 'DEPOT_GRAND', duree: '6M', nom: 'Grand Dépôt Kaloum', telephone: '620 11 22 33', montant: 1 }); assert.equal(dr.status, 200);
  const dj = await dr.json(); assert.equal(dj.montant, 1890000); assert.equal(dj.categorie, 'Grand dépôt / magasin structuré');
  assert.equal((await dem({ categorie: 'DEPOT_GRAND', duree: '6M', nom: 'X', telephone: 'abc' })).status, 400);
  assert.equal((await dem({ categorie: 'DEPOT_GRAND', duree: '6M', nom: 'Robot', telephone: '620000000', site: 'spam' })).status, 200);
  const dl = (await call('GET', '/api/demandes')).json; const g = dl.find((x) => x.name === 'Grand Dépôt Kaloum');
  assert.equal(g.amount, 1890000); assert.equal(g.status, 'NOUVELLE'); assert.ok(!dl.some((x) => x.name === 'Robot'));
  assert.equal((await call('POST', '/api/demandes/' + g.id, { statut: 'traitee' })).status, 200);
  for (let i = 0; i < 2; i++) await dem({ categorie: 'DEPOT_GRAND', duree: '1M', nom: 'Z' + i, telephone: '620000000' });
  assert.equal((await dem({ categorie: 'DEPOT_GRAND', duree: '1M', nom: 'Trop', telephone: '620000000' })).status, 429, 'demandes limitées');
  assert.equal((await call('POST', '/api/abonnes/' + bt.id + '/essai', {})).status, 409, 'un seul essai');
  // paiement : le montant vient du tarif, jamais du formulaire ; reste « à vérifier » tant qu'il n'est pas confirmé
  r = await call('POST', '/api/abonnes/' + bt.id + '/paiements', { formule: '1M', moyen: 'Orange Money', reference: 'OM-TEST-1', montant: 1 }); assert.equal(r.status, 200); const p1 = r.json.id;
  r = await call('GET', '/api/abonnes/' + bt.id); assert.equal(r.json.abonnement.statut, 'ESSAI'); assert.equal(r.json.abonnement.enAttente, 1); assert.equal(r.json.tarif.mensuel, 350000);
  r = await call('POST', '/api/abonnes/' + bt.id + '/paiements/' + p1 + '/confirmer', {}); assert.equal(r.status, 200);
  assert.match(r.json.facture, /^SYL-FAC-\d{6}$/); assert.equal(r.json.debut, sous.plusDays(essaiFin, 1), 'payé pendant l’essai : commence après l’essai');
  assert.equal((await call('POST', '/api/abonnes/' + bt.id + '/paiements/' + p1 + '/confirmer', {})).status, 409, 'jamais deux fois');
  r = await call('GET', '/api/abonnes/' + bt.id); assert.equal(r.json.abonnement.statut, 'ACTIF'); const fin1 = r.json.abonnement.fin;
  // renouvellement 6 mois avec réduction de 10 %
  r = await call('POST', '/api/abonnes/' + bt.id + '/paiements', { formule: '6M', reference: 'OM-TEST-2' }); const p2 = r.json.id;
  r = await call('POST', '/api/abonnes/' + bt.id + '/paiements/' + p2 + '/confirmer', {}); assert.equal(r.json.debut, sous.plusDays(fin1, 1));
  // refus
  r = await call('POST', '/api/abonnes/' + bt.id + '/paiements', { formule: '1M', reference: 'FAUX' }); const p3 = r.json.id;
  assert.equal((await call('POST', '/api/abonnes/' + bt.id + '/paiements/' + p3 + '/refuser', { motif: 'argent non reçu' })).status, 200);
  // facture : seulement pour un paiement confirmé
  let f = await fetch(base + '/api/factures/' + p2, { headers: { cookie } }); const html = await f.text();
  assert.equal(f.status, 200); assert.match(html, /PAYÉ/); assert.match(html, /Total : 1 890 000 GNF/); assert.match(html, /Réduction 6 mois \(10 %\)/); assert.match(html, /un million huit cent quatre-vingt-dix mille francs guinéens/);
  assert.equal((await fetch(base + '/api/factures/' + p3, { headers: { cookie } })).status, 404);
  assert.equal((await fetch(base + '/api/factures/' + p1)).status, 401, 'factures réservées au propriétaire');
  // historique complet
  const h = (await call('GET', '/api/abonnes/' + bt.id + '/historique')).json;
  assert.equal(h.paiements.length, 3); assert.ok(h.evenements.some((e) => e.kind === 'PAIEMENT_CONFIRME')); assert.ok(h.evenements.some((e) => e.kind === 'TARIF_CLIENT'));
  assert.ok(h.messages.some((m) => m.kind === 'PAIEMENT_CONFIRME' && m.status === 'NON_ENVOYE'), 'sans canal : message gardé, marqué non envoyé');
  // arrêt : l'accès reste ouvert jusqu'à la fin payée
  assert.equal((await call('POST', '/api/abonnes/' + bt.id + '/statut', { action: 'arret', motif: 'test' })).status, 200);
  r = await call('GET', '/api/abonnes/' + bt.id); assert.equal(r.json.abonnement.statut, 'ACTIF'); assert.ok(r.json.abonnement.arret);
  assert.equal((await call('POST', '/api/abonnes/' + bt.id + '/statut', { action: 'annuler_arret' })).status, 200);
  // synthèse
  const y = (await call('GET', '/api/abonnements/synthese')).json;
  assert.equal(y.paiementsConfirmes, 2); assert.equal(y.recettesTotal, 350000 + 1890000); assert.equal(y.demandes, 2); assert.equal(y.renouvellements, 1); assert.ok(y.actifs >= 1);
  // secteur « à partir de » : prix propre au client obligatoire
  const ed = (await call('GET', '/api/abonnes')).json.find((a) => a.slug === 'eternel-delice');
  await call('POST', '/api/abonnes/' + ed.id, { secteur: 'LOGISTIQUE' });
  r = await call('POST', '/api/abonnes/' + ed.id + '/paiements', { formule: '1M' }); assert.equal(r.status, 409); assert.match(r.json.error, /prix mensuel/);
  assert.equal((await call('POST', '/api/abonnes/' + ed.id, { prix_mensuel: '1 500 000' })).status, 200);
  r = await call('GET', '/api/abonnes/' + ed.id); assert.equal(r.json.tarif.mensuel, 1500000); assert.equal(r.json.tarif.durees.find((d) => d.code === '12M').prix, 15300000);
  await call('POST', '/api/abonnes/' + ed.id, { secteur: '', prix_mensuel: '' });
  // rappels automatiques sans doublon, puis impayé, puis décision à 3 mois
  await pool.query('update master_subscribers set sub_end=$2 where id=$1', [ed.id, sous.plusDays(sous.today(), 6)]);
  const notes = []; const deps = { notify: async (k, t) => { notes.push(t); return { sent: [] }; } };
  let n = await sous.runRappels(pool, deps); assert.ok(n.faits >= 1); n = await sous.runRappels(pool, deps); assert.equal(n.faits, 0, 'pas de doublon');
  const steps = (await pool.query('select step from master_sub_reminders where subscriber_id=$1', [ed.id])).rows.map((x) => x.step); assert.ok(steps.includes('J-7'));
  await pool.query('update master_subscribers set sub_end=$2 where id=$1', [ed.id, sous.plusDays(sous.today(), -10)]);
  await sous.runRappels(pool, deps); r = await call('GET', '/api/abonnes/' + ed.id); assert.equal(r.json.abonnement.statut, 'IMPAYE');
  await pool.query('update master_subscribers set sub_end=$2 where id=$1', [ed.id, sous.plusDays(sous.today(), -95)]);
  await sous.runRappels(pool, deps); r = await call('GET', '/api/abonnes/' + ed.id); assert.equal(r.json.abonnement.statut, 'DECISION');
  assert.ok(notes.some((t) => /décision à prendre/.test(t)));
  assert.equal((await call('POST', '/api/abonnes/' + ed.id + '/statut', { action: 'revoquer' })).status, 200);
  r = await call('GET', '/api/abonnes/' + ed.id); assert.equal(r.json.abonnement.statut, 'REVOQUE'); assert.equal(r.json.abonnement.acces, false);
});

test('Centre de contrôle : registre des applications, protocole signé SYL-APP/1, décisions du Master, notifications réelles', async () => {
  const centre = require('../src/centre');
  let apps = (await call('GET', '/api/applications')).json;
  const A = (c) => apps.find((a) => a.code === c);
  assert.deepStrictEqual(apps.map((a) => a.code), ['SYL-LOGISTIQUE', 'SYL-BOULANGERIE', 'RESTO-GESTION', 'SYL-MOBILE']);
  assert.equal(A('RESTO-GESTION').etat.code, 'EN_ATTENTE', 'aucune connexion inventée'); assert.equal(A('SYL-MOBILE').etat.code, 'EN_ATTENTE');
  assert.equal(A('SYL-BOULANGERIE').entreprises, 2);
  assert.ok(A('RESTO-GESTION').offres.some((o) => o.libelle === 'Restaurant'));
  // clé : réservée au propriétaire, affichage tracé
  assert.equal((await call('GET', '/api/applications/RESTO-GESTION/cle', undefined, '')).status, 401);
  const k = (await call('GET', '/api/applications/RESTO-GESTION/cle')).json; assert.match(k.cle, /^[a-f0-9]{64}$/);
  assert.equal((await call('GET', '/api/applications/SYL-LOGISTIQUE/cle')).status, 400);
  const signe = async (chemin, corps, o = {}) => {
    const raw = JSON.stringify(corps), t = String(o.t || Date.now()), n = o.n || require('crypto').randomBytes(12).toString('hex');
    const sig = o.sig || centre.signer(o.cle || k.cle, t, n, raw);
    const r = await fetch(base + chemin, { method: 'POST', headers: { 'content-type': 'application/json', 'x-syl-app': o.app || 'RESTO-GESTION', 'x-syl-time': t, 'x-syl-nonce': n, 'x-syl-signature': sig, 'x-forwarded-for': '10.7.7.' + (o.ip || 1) }, body: raw });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
  const ent = { id: 'resto-aaa', nom: 'Le Baobab', ville: 'Conakry', responsable: 'Aïssatou', telephone: '224620000001', statut: 'actif', fin: '2027-01-31', utilisateurs: 6, categorie: 'RESTAURANT', ventes: 999999 };
  // refus : pas de signature, mauvaise clé, heure trop ancienne, application inconnue
  assert.equal((await fetch(base + '/v1/app/sync', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await signe('/v1/app/sync', { entreprises: [ent] }, { cle: 'f'.repeat(64) })).status, 401);
  assert.equal((await signe('/v1/app/sync', { entreprises: [ent] }, { t: Date.now() - 10 * 60000 })).status, 401);
  assert.equal((await signe('/v1/app/sync', { entreprises: [ent] }, { app: 'INCONNUE' })).status, 401);
  apps = (await call('GET', '/api/applications')).json; assert.equal(A('RESTO-GESTION').etat.code, 'EN_ATTENTE', 'toujours en attente après des refus');
  // premier échange réel : application branchée, entreprise déclarée
  let r = await signe('/v1/app/sync', { version: '2.0.0', entreprises: [ent, { id: 'resto-bbb', nom: 'Chez Fanta', statut: 'essai', utilisateurs: 2 }] });
  assert.equal(r.status, 200); assert.equal(r.json.nouvelles, 2); assert.deepStrictEqual(r.json.decisions, []);
  const nonce = 'rejeu-rejeu-rejeu-01';
  assert.equal((await signe('/v1/app/sync', { entreprises: [] }, { n: nonce })).status, 200);
  assert.equal((await signe('/v1/app/sync', { entreprises: [] }, { n: nonce })).status, 409, 'requête rejouée refusée');
  apps = (await call('GET', '/api/applications')).json;
  assert.equal(A('RESTO-GESTION').statut, 'ACTIVE'); assert.equal(A('RESTO-GESTION').etat.code, 'CONNECTEE'); assert.equal(A('RESTO-GESTION').version, '2.0.0');
  assert.equal(A('RESTO-GESTION').entreprises, 2); assert.equal(A('RESTO-GESTION').utilisateurs, 8);
  // l'entreprise apparaît dans Mes abonnés, séparée, sans données commerciales
  const subs = (await call('GET', '/api/abonnes')).json; const b = subs.find((x) => x.nom === 'Le Baobab');
  assert.ok(b); assert.equal(b.application.code, 'RESTO-GESTION'); assert.equal(b.application.statut, 'ACTIF'); assert.equal(b.application.fin, '2027-01-31'); assert.equal(b.application.utilisateurs, 6);
  assert.match(b.identifiant, /^SYL-ENT-\d{6}$/); assert.equal(JSON.stringify(b).includes('999999'), false, 'aucune donnée commerciale gardée');
  const row = (await pool.query("select * from master_subscribers where external_id='resto-aaa'")).rows[0]; assert.equal(row.sector_code, 'RESTAURANT');
  // mise à jour, pas de doublon
  r = await signe('/v1/app/sync', { entreprises: [{ ...ent, nom: 'Le Baobab Kipé', utilisateurs: 7 }] }); assert.equal(r.json.nouvelles, 0);
  assert.equal((await pool.query("select count(*)::int n from master_subscribers where app_code='RESTO-GESTION'")).rows[0].n, 2);
  // décision du Master : suspendre → l'application la reçoit ; réactiver → elle disparaît
  assert.equal((await call('POST', '/api/abonnes/' + b.id + '/statut', { action: 'suspendre' })).status, 200);
  r = await signe('/v1/app/sync', { entreprises: [] }); assert.deepStrictEqual(r.json.decisions, [{ id: 'resto-aaa', acces: false, statut: 'suspendu' }]);
  r = await signe('/v1/app/licence', { id: 'resto-aaa' }); assert.equal(r.json.acces, false);
  r = await signe('/v1/app/licence', { id: 'resto-bbb' }); assert.equal(r.json.acces, true);
  r = await signe('/v1/app/licence', { id: 'inconnu' }); assert.equal(r.json.connue, false); assert.equal(r.json.acces, true);
  assert.equal((await call('POST', '/api/abonnes/' + b.id + '/statut', { action: 'reactiver' })).status, 200);
  r = await signe('/v1/app/sync', { entreprises: [] }); assert.deepStrictEqual(r.json.decisions, []);
  // événement réel → notification ; type inconnu refusé
  assert.equal((await signe('/v1/app/evenement', { type: 'PIRATAGE', message: 'x' })).status, 400);
  r = await signe('/v1/app/evenement', { type: 'ASSISTANCE', entreprise: 'resto-aaa', message: 'La caisse ne s’ouvre plus.' }); assert.equal(r.status, 200);
  let nt = (await call('GET', '/api/notifications')).json;
  assert.ok(nt.notifications.some((n) => /Demande d’assistance — SYL RESTAURANT/.test(n.title) && n.level === 'attention'));
  assert.ok(nt.notifications.some((n) => /Application branchée/.test(n.title)));
  assert.ok(nt.notifications.some((n) => /Nouvelle entreprise — Le Baobab/.test(n.title)));
  assert.ok(nt.nonLues >= 4);
  const h = (await call('GET', '/api/abonnes/' + b.id + '/historique')).json; assert.ok(h.evenements.some((e) => e.kind === 'APP_ASSISTANCE'));
  // suspension de l'application entière : ses requêtes sont refusées
  assert.equal((await call('POST', '/api/applications/RESTO-GESTION', { statut: 'SUSPENDUE' })).status, 200);
  assert.equal((await signe('/v1/app/sync', { entreprises: [] })).status, 403);
  assert.equal((await call('POST', '/api/applications/RESTO-GESTION', { statut: 'ACTIVE' })).status, 200);
  // application silencieuse : une seule alerte par silence
  await pool.query("update master_apps set last_seen_at = now() - interval '4 hours' where code='RESTO-GESTION'");
  const alerte = centre.centreNotifications(pool, null);
  assert.equal(await centre.surveiller(pool, alerte), 1); assert.equal(await centre.surveiller(pool, alerte), 0);
  apps = (await call('GET', '/api/applications')).json; assert.equal(A('RESTO-GESTION').etat.code, 'SILENCE');
  // changement de clé : l'ancienne ne marche plus
  assert.equal((await call('POST', '/api/applications/RESTO-GESTION/cle/renouveler', {})).status, 200);
  assert.equal((await signe('/v1/app/sync', { entreprises: [] })).status, 401);
  const k2 = (await call('GET', '/api/applications/RESTO-GESTION/cle')).json; assert.notEqual(k2.cle, k.cle);
  assert.equal((await signe('/v1/app/sync', { entreprises: [] }, { cle: k2.cle })).status, 200);
  // nouvelle application : en attente, jamais connectée tant qu'elle n'a rien envoyé
  assert.equal((await call('POST', '/api/applications', { code: 'syl-fashion', nom: 'SYL Fashion', categorie: 'Boutiques', adresse: 'http://pas-https' })).status, 400);
  assert.equal((await call('POST', '/api/applications', { code: 'syl-fashion', nom: 'SYL Fashion', categorie: 'Boutiques' })).status, 200);
  apps = (await call('GET', '/api/applications')).json; assert.equal(A('SYL-FASHION').etat.code, 'EN_ATTENTE');
  // notifications : tout marquer comme lu
  assert.equal((await call('POST', '/api/notifications/lues', { toutes: true })).status, 200);
  nt = (await call('GET', '/api/notifications')).json; assert.equal(nt.nonLues, 0);
  // journal : refus et affichages de clé tracés
  const au = (await call('GET', '/api/audit')).json;
  for (const a of ['APP_REQUETE_REFUSEE', 'APP_CLE_AFFICHEE', 'APP_BRANCHEE', 'APP_CLE_RENOUVELEE']) assert.ok(au.some((l) => l.action === a), a);
  // guide du protocole réservé au propriétaire
  assert.equal((await fetch(base + '/api/docs/protocole', { headers: { cookie } })).status, 200);
  assert.equal((await fetch(base + '/api/docs/protocole')).status, 401);
});

test('Demande d’inscription → dossier d’entreprise : identifiant, application affectée, rien d’activé', async () => {
  const dl = (await call('GET', '/api/demandes')).json; const d = dl.find((x) => x.name === 'Grand Dépôt Kaloum');
  assert.ok(d);
  assert.equal((await call('POST', '/api/demandes/' + d.id + '/dossier', { application: 'INCONNUE' })).status, 400);
  const r = await call('POST', '/api/demandes/' + d.id + '/dossier', { application: 'SYL-MOBILE' }); assert.equal(r.status, 200); assert.match(r.json.identifiant, /^SYL-ENT-/);
  assert.equal((await call('POST', '/api/demandes/' + d.id + '/dossier', { application: 'SYL-MOBILE' })).status, 409);
  const a = (await call('GET', '/api/abonnes/' + r.json.id)).json;
  assert.equal(a.abonnement.secteur, 'DEPOT_GRAND'); assert.equal(a.abonnement.dureeChoisie, '6M'); assert.equal(a.abonnement.statut, 'A_DEFINIR'); assert.equal(a.application.code, 'SYL-MOBILE');
});
