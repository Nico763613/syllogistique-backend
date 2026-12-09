/* =====================================================================
   GUIDAGE PAS À PAS : un bandeau « Prochaine étape » en haut de chaque écran
   (flèche verte, phrase simple). Il n'ajoute aucune action : il explique quoi faire.
   Le bouton « J'ai compris » le masque pour cet écran ; « ? Aide » le rouvre.
   ===================================================================== */
const GUIDE_HINTS = {
  dashboard: ['Vue d\'ensemble', 'Regardez les chiffres du jour, puis touchez une carte pour ouvrir le détail.'],
  home: ['Bienvenue', 'Choisissez dans le menu ce que vous voulez faire. Le bouton ← vous ramène toujours en arrière.'],
  trucks: ['Camions', 'Touchez un camion pour voir sa fiche. Pour en ajouter un, utilisez le bouton vert en haut.'],
  'service-vehicles': ['Véhicules de service', 'Touchez un véhicule pour voir sa fiche et son historique.'],
  vehicles: ['Camions et véhicules', 'Touchez une ligne pour ouvrir la fiche. Le bouton vert sert à ajouter.'],
  drivers: ['Chauffeurs', 'Touchez un chauffeur pour voir son dossier, ses documents et ses missions.'],
  fuel: ['Carburant', 'Enregistrez chaque plein : choisissez le véhicule, saisissez les litres, puis validez.'],
  maintenance: ['Entretien et pannes', 'Ouvrez une panne pour la suivre. Terminez toujours par « Clôturer » quand c\'est réparé.'],
  stock: ['Stock', 'Vérifiez les quantités. Les lignes en rouge sont à commander en premier.'],
  purchases: ['Achats', 'Créez la demande, puis suivez son état : demandée, validée, reçue.'],
  needs: ['Besoins', 'Notez ce qui manque. Le responsable valide ensuite l\'achat.'],
  daily: ['Fiche du jour', 'Remplissez la fiche de la journée, puis envoyez-la pour validation.'],
  caisse: ['Caisse', 'Notez chaque entrée et sortie d\'argent. Faites le total avant de fermer la journée.'],
  ventes: ['Ventes', 'Créez la vente, encaissez, puis envoyez le reçu au client sur WhatsApp.'],
  compta: ['Comptabilité', 'Contrôlez les dépenses à valider, puis exportez en PDF ou Excel si besoin.'],
  'ops-validation': ['À valider', 'Ouvrez chaque dépense en attente et choisissez « Valider » ou « Refuser ».'],
  'driver-missions': ['Missions', 'Créez une mission, choisissez le chauffeur, puis suivez son avancement.'],
  'driver-expenses': ['Dépenses des chauffeurs', 'Ouvrez les dépenses en attente et validez-les une par une.'],
  'driver-sheets': ['Fiches chauffeurs', 'Contrôlez les fiches envoyées par les chauffeurs.'],
  'driver-board': ['Suivi des chauffeurs', 'Chaque colonne est une étape. Touchez un dossier pour voir son historique.'],
  'driver-devices': ['Téléphones des chauffeurs', 'Autorisez ou retirez un téléphone. Un téléphone retiré ne peut plus se connecter.'],
  settings: ['Réglages', 'Changez le nom, le logo et les coordonnées de l\'entreprise. Pensez à enregistrer.'],
  sync: ['Synchronisation', 'Sans internet, tout est gardé sur le téléphone puis envoyé au retour du réseau.']
};
const GUIDE_DEFAULT = ['Étape suivante', 'Lisez l\'écran de haut en bas, puis touchez le bouton vert pour continuer. Le bouton ← revient en arrière.'];
function guideKey(v) { return 'syl-guide-off-' + v; }
function guideOff(v) { try { return localStorage.getItem(guideKey(v)) === '1'; } catch (e) { return false; } }
function guideSet(v, off) { try { if (off) localStorage.setItem(guideKey(v), '1'); else localStorage.removeItem(guideKey(v)); } catch (e) {} }
function guideHtml(v) {
  const h = GUIDE_HINTS[v] || GUIDE_DEFAULT;
  const dg = typeof DG_ROLES !== 'undefined' && state.user && DG_ROLES.includes(state.user.role);
  const txt = dg ? 'Vous consultez cet écran en lecture seule. ' + h[1] : h[1];
  return `<div class="guide-bar" id="guide-bar" role="note"><span class="guide-arrow" aria-hidden="true">➜</span><div class="guide-txt"><b>${h[0]}</b><span>${txt}</span></div><button class="btn-ghost guide-ok" onclick="guideHide()">J'ai compris</button></div>`;
}
function guideHide() { guideSet(state.view, true); const b = document.getElementById('guide-bar'); if (b) b.remove(); guideHelpBtn(); }
function guideShow() { guideSet(state.view, false); const r = document.getElementById('view-root'); if (!r) return; const old = document.getElementById('guide-bar'); if (old) old.remove(); r.insertAdjacentHTML('afterbegin', guideHtml(state.view)); const q = document.getElementById('guide-help'); if (q) q.remove(); }
function guideHelpBtn() {
  const t = document.getElementById('view-title'); if (!t || document.getElementById('guide-help')) return;
  t.insertAdjacentHTML('afterend', '<button id="guide-help" class="btn-ghost guide-help" onclick="guideShow()" aria-label="Aide : que faire sur cet écran ?">? Aide</button>');
}
function guideApply() {
  try {
    const r = document.getElementById('view-root'); const v = state.view;
    if (!r || !v || !state.user || document.getElementById('driver-app')?.offsetParent) return;
    const q = document.getElementById('guide-help'); if (q) q.remove();
    const old = document.getElementById('guide-bar'); if (old) old.remove();
    if (r.querySelector('.empty') && r.children.length === 1) return;
    if (guideOff(v)) { guideHelpBtn(); return; }
    r.insertAdjacentHTML('afterbegin', guideHtml(v));
  } catch (e) { /* le guidage ne doit jamais bloquer l'écran */ }
}
{ const _rv2 = renderView; renderView = async function (view) { const r = await _rv2(view); if (!window._silent) guideApply(); return r; }; }
