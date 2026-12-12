/* ---------- Nouvelle entreprise cliente (propriétaire de la plateforme uniquement) ----------
   Visible seulement si le serveur reconnaît le compte connecté comme propriétaire (PLATFORM_OWNER_EMAILS).
   Crée l'entreprise, son premier site et son Super administrateur (mot de passe provisoire à changer). */
async function platformOwnerPanel() {
  if (state.demo || !state.user || state.user.role !== 'SUPER_ADMIN') return;
  try { await api('/platform/owner'); } catch (e) { return; } // pas propriétaire : aucun écran
  const host = root(); if (!host || document.getElementById('po-panel')) return;
  const p = document.createElement('div'); p.className = 'panel'; p.id = 'po-panel';
  p.innerHTML = `<h3><svg class="ic" aria-hidden="true"><use href="#i-users"/></svg> Nouvelle entreprise cliente</h3>
    <div class="desc">Crée l'entreprise, son premier site et son Super administrateur. Il changera le mot de passe provisoire à sa première connexion. Ses données restent séparées des vôtres.</div>
    <div id="po-prog" class="fp-bar"></div>
    <label>Nom de l'entreprise</label><input id="po-name" autocomplete="organization">
    <label>Premier site (dépôt, base, chantier)</label><input id="po-site">
    <label>Ville ou lieu du site (facultatif)</label><input id="po-loc">
    <label>Prénom du responsable</label><input id="po-fn" autocomplete="off">
    <label>Nom du responsable</label><input id="po-ln" autocomplete="off">
    <label>E-mail de connexion du responsable</label><input id="po-mail" type="email" autocomplete="off" inputmode="email">
    <label>Téléphone du responsable (facultatif)</label><input id="po-tel" inputmode="tel" autocomplete="off">
    <label>Mot de passe provisoire (8 caractères, lettres et chiffres)</label><input id="po-pw" type="text" autocomplete="off">
    <button class="btn gold" style="margin-top:10px" onclick="platformOwnerCreate()">Créer l'entreprise</button>
    <div id="po-msg"></div>`;
  host.appendChild(p);
  formProgress('po-prog', [
    { id: 'po-name', ok: (v) => v.length >= 2 },
    { id: 'po-site', ok: (v) => v.length >= 2 },
    { id: 'po-fn', ok: (v) => v.length >= 2 },
    { id: 'po-ln', ok: (v) => v.length >= 2 },
    { id: 'po-mail', ok: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) },
    { id: 'po-pw', ok: (v) => v.length >= 8 && /[A-Za-z]/.test(v) && /\d/.test(v) },
  ]);
}
async function platformOwnerCreate() {
  const g = (i) => document.getElementById(i).value.trim(), m = document.getElementById('po-msg');
  const body = { name: g('po-name'), siteName: g('po-site'), adminFirstName: g('po-fn'), adminLastName: g('po-ln'), adminEmail: g('po-mail'), adminTemporaryPassword: g('po-pw') };
  if (g('po-loc')) body.siteLocation = g('po-loc');
  if (g('po-tel')) body.adminPhone = g('po-tel');
  try {
    await api('/platform/organizations/owner', { method: 'POST', body });
    formValidated('po-prog');
    m.innerHTML = `<div class="msg ok">Entreprise « ${esc(body.name)} » créée. Transmettez au responsable son e-mail de connexion et le mot de passe provisoire : il devra le changer à sa première connexion.</div>`;
  } catch (e) { m.innerHTML = `<div class="msg err">${esc((e && e.message) || 'Création impossible.')}</div>`; }
}
