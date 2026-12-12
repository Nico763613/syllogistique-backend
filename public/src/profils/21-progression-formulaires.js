/* ---------- Progression des formulaires (règle du DG du 10/12/2026, pour toutes les applications) ----------
   Pendant la saisie : « Plus que N champs », coche verte sur chaque champ bien rempli ; à l'envoi réussi : « Validé ».
   Utilisation : formProgress('id-du-bandeau', [{ id: 'champ', ok: (valeur) => vrai/faux }, ...]) puis formValidated('id-du-bandeau'). */
function formProgress(boxId, fields) {
  const box = document.getElementById(boxId);
  if (!box) return;
  const update = () => {
    let left = 0;
    fields.forEach((f) => {
      const el = document.getElementById(f.id);
      if (!el) return;
      const good = !!f.ok(String(el.value || '').trim());
      el.classList.toggle('fp-ok', good);
      if (!good) left++;
    });
    box.className = 'fp-bar' + (left ? '' : ' done');
    box.textContent = left ? `Plus que ${left} champ${left > 1 ? 's' : ''} à remplir` : 'Tout est rempli : vous pouvez valider';
  };
  fields.forEach((f) => {
    const el = document.getElementById(f.id);
    if (el) { el.addEventListener('input', update); el.addEventListener('change', update); }
  });
  update();
}
function formValidated(boxId) {
  const box = document.getElementById(boxId);
  if (box) { box.className = 'fp-bar done'; box.textContent = 'Validé'; }
}
