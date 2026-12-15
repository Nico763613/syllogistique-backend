
## 2026-11-27 — Un seul endroit par action, menus sans doublon
- Décision : l'ajout d'un chauffeur se fait uniquement dans « Appareils chauffeurs » ; chaque écran n'apparaît qu'une fois par menu ; recherche générale remplacée par un slogan.
- Raison : demande du client, éviter que l'utilisateur ajoute la même personne à plusieurs endroits.
- Risque accepté : les anciens raccourcis vers « Ajouter un chauffeur » dans Chauffeurs renvoient désormais vers Appareils chauffeurs ; la recherche générale est masquée (code conservé).

## 2026-11-27 — Messages d'erreur toujours en français
- Décision : tout message renvoyé par le serveur en anglais (messages par défaut du framework, validation des champs, coupure réseau) est traduit dans l'application avant affichage ; un message anglais non reconnu est remplacé par un message français clair selon le type d'erreur.
- Raison : les utilisateurs ne lisent pas l'anglais.
- Risque accepté : un message anglais très particulier peut être remplacé par un message plus général.

## 2026-11-27 — Un menu = un seul contenu
- Décision : un écran ouvert depuis une rubrique précise du menu (Entrées, Sorties, Chauffeurs camion, Carburant par camion…) n'affiche que cette rubrique ; la barre d'onglets qui répétait le menu est masquée. Le bandeau « Ressources humaines » qui doublait le menu est désactivé. Chauffeurs camion, Chauffeurs véhicule de service et Archives sont trois rubriques séparées du menu.
- Raison : éviter les doublons et le mélange d'informations demandés par le client.
- Risque accepté : ouvert autrement que par le menu (lien interne), l'écran garde sa barre d'onglets complète.

## 2026-11-27 — Plus aucune rubrique « bientôt disponible »
- Décision : le DG consulte le journal d'activité (lecture seule, `GET /audit` ouvert au rôle DIRECTEUR_GENERAL) ; le gestionnaire de stock a un écran « Répertoire fournisseurs » séparé des Achats.
- Raison : consigne n° 23 du client (pas de page vide ni de rubrique inachevée).
- Risque accepté : le journal affiche au plus les 300 opérations les plus récentes par recherche (réduire la période pour remonter plus loin).

## 2026-11-27 — Reprise de session après chargement complet
- Décision : la reconnexion automatique (session déjà ouverte) attend que tous les scripts de l'interface soient chargés.
- Raison : elle s'arrêtait sur l'erreur « spaceApply is not defined » et pouvait laisser le menu du rôle non appliqué.
- Risque accepté : aucun (quelques millisecondes de plus au démarrage).

## 2026-11-27 — Entrée/sortie de stock : message visible
- Décision : toute erreur de « Nouvelle entrée / Nouvelle sortie » (aucun article, réseau) s'affiche à l'écran.
- Raison : le bouton semblait ne rien faire quand aucun article n'existait.

## 2026-11-27 — Le DG gère les comptes de ses responsables
- Décision : le DG reste en lecture seule, sauf pour créer, modifier, suspendre et inviter les comptes qu'il encadre (POST /staff, PATCH /staff/:id, POST /staff/:id/status, POST /staff/invite). Les rapports du personnel restent interdits en écriture.
- Raison : l'écran « Gestion des responsables » échouait à chaque enregistrement (le garde global bloquait toute écriture du DG).
- Risque accepté : surface d'écriture du DG élargie, limitée par la hiérarchie serveur (canManageRole) et testée dans scripts/functional4.js.

## 2026-11-27 — Responsable commercial et Caissier ajoutés aux comptes créés par le DG
- Décision : ajout de RESPONSABLE_COMMERCIAL et CAISSIER à la liste des postes de bureau (staff.dto) et à l'écran du DG.
- Raison : la hiérarchie les plaçait déjà sous le DG, mais aucun écran ne permettait de les créer.
- Risque accepté : aucun nouveau droit, seulement un formulaire qui manquait.

## 2026-11-27 — Test automatique des circuits sur base réelle
- Décision : scripts/functional4.js (droits par rôle, comptes du DG, circuit panne, circuit chauffeur jusqu'au paiement) ajouté à l'intégration continue.
- Raison : prouver les circuits de bout en bout sur une vraie base PostgreSQL de test, sans toucher aux données réelles.

## 2026-11-27 — Journal limité au domaine pour le stock et la flotte
- Décision : GET /audit filtre côté serveur les entités lisibles par le gestionnaire de stock (stock, achats, besoins, fournisseurs) et le gestionnaire de flotte (véhicules, chauffeurs, carburant, maintenance, fiches, missions).
- Raison : le test des droits a montré que le gestionnaire de stock pouvait lire tout le journal, y compris les comptes utilisateurs.
- Risque accepté : un nouvel écran d'historique d'un autre domaine resterait vide pour ces rôles tant que la liste n'est pas complétée.

## 2026-11-27 — Cloisonnement par site : identifiants, listes, comptes suspendus, mot de passe provisoire
- Décision : (1) la base refuse l'accès par identifiant à un élément d'un autre site (contexte de requête + contrôle Prisma) ; (2) le site de l'utilisateur est réellement imposé dans les listes sans ?siteId (Express 5 recalculait req.query, l'ancienne affectation était perdue) ; (3) un compte suspendu ou supprimé perd l'accès en 20 s maximum ; (4) le changement du mot de passe provisoire est imposé par le serveur.
- Raison : contrôle final de sécurité ; défauts prouvés par scripts/functional5.js sur base de test.
- Risque accepté : les opérations dans une transaction Prisma ne passent pas par le contrôle par identifiant (elles restent protégées par les contrôles métier existants) ; cache d'état de compte de 20 s.

## 2026-12-08 — Master : téléphone de confiance 30 jours
- Décision : après un code à 6 chiffres réussi, le propriétaire peut cocher « Faire confiance à ce téléphone pendant 30 jours » ; il ne saisit alors que l'e-mail et le mot de passe. La 2FA reste active.
- Raison : le code à chaque connexion était trop pénible ; la retirer aurait été trop risqué.
- Risque accepté : un téléphone volé avec le mot de passe connu ou enregistré permet d'entrer pendant 30 jours. Parade : changer le mot de passe (annule la confiance). La déconnexion ne l'annule pas ; pas encore de liste des téléphones de confiance.

## 2026-11-27 — Plateforme multi-entreprises : filtre central entreprise / site
- Décision : un filtre unique (src/common/tenant-scope.ts) s'applique à toute requête Prisma d'un utilisateur connecté : lectures, comptages, modifications et suppressions groupées, créations (y compris imbriquées) et transactions. Toute référence donnée (véhicule, article, client…) doit appartenir au même périmètre. Une table non classée est refusée par défaut.
- Décision : le Super administrateur est limité à SA propre entreprise (la supervision de toutes les entreprises reste dans la console Master, serveur séparé).
- Décision : catégories de stock et types de maintenance sans entreprise = catalogue commun en lecture seule ; chaque entreprise modifie seulement les siennes.
- Décision : requêtes SQL directes revues une à une (appareils, demandes de prix, paiements mobiles en attente, inscriptions chauffeur, numérotation, types de clients).
- Raison : exigence « plateforme multi-entreprises et multi-sites sécurisée dès la conception ».
- Risques acceptés : (1) numérotation des documents commune à la plateforme (réglable seulement par l'entreprise principale) — bloquant pour vendre la facturation à plusieurs entreprises sur un même serveur ; (2) inscriptions publiques de chauffeurs rattachées à l'entreprise principale ; (3) fichiers joints protégés par lien non devinable seulement.

## 2026-11-27 — Conflits de synchronisation par numéro de version
- Décision : 11 types de fiches portent un numéro de version. Une modification envoyée avec une version dépassée par la modification d'une AUTRE personne n'écrase rien : elle devient un conflit à arbitrer par un responsable (jamais par l'auteur, jamais par le DG). Un même compte sur deux appareils n'entre pas en conflit avec lui-même.
- Risque accepté : un conflit venant de l'écran (et non d'une saisie hors ligne) ne peut être arbitré qu'en gardant la valeur du serveur : la personne ressaisit si besoin.

## 2026-11-27 — Migrations numérotées
- Décision : prisma/migrations-sql/NNNN_nom.up.sql / .down.sql, appliquées au démarrage avec verrou, sauvegarde préalable, transaction, historique (schema_migrations) et retour arrière de la dernière migration. Procédure : docs/MIGRATIONS.md.

## 2026-11-27 — Récupération du mot de passe par code
- Décision : code à 6 chiffres, 15 minutes, 5 essais, usage unique, stocké sous forme d'empreinte HMAC ; réponse identique que le compte existe ou non ; 3 demandes par compte et 10 par adresse IP par heure. Tant que l'envoi d'e-mails n'est pas disponible, les responsables sont prévenus et remettent le code en main propre après vérification d'identité (Utilisateurs → « Code de récupération »).
- Risque accepté : la vérification d'identité par le responsable repose sur sa vigilance (rappel affiché à chaque remise de code).

## 2026-11-27 — Accès plateforme pour créer une entreprise
- Décision : POST /platform/organizations, protégé par la variable PLATFORM_ADMIN_KEY (comparaison en temps constant, 5 essais/minute). Sans la variable, la route répond « introuvable ».

## 2026-11-27 — Synchronisation : déduplication stricte et modification partielle
- **Décision** : une opération synchronisée n'est ignorée comme « déjà traitée » que si le même appareil renvoie exactement la même opération avec le même contenu. Une fiche existante est mise à jour avec les seuls champs envoyés (plus d'« upsert » exigeant tous les champs). Le champ `version` ne peut jamais venir du téléphone.
- **Raison** : les tests ont montré qu'une 2e modification de la même fiche (ou une opération sans identifiant d'appareil) était perdue sans message, et qu'une modification partielle faite hors ligne était rejetée.
- **Risque accepté** : la comparaison porte sur les 20 derniers envois réussis de l'appareil pour cette fiche ; au-delà, un renvoi très ancien serait rejoué (sans danger pour une mise à jour, la version empêche l'écrasement d'autrui).

## 2026-11-27 — Accès plateforme : clé vérifiée avant tout
- **Décision** : la clé `x-platform-key` est contrôlée par un garde qui passe avant la validation du contenu.
- **Raison** : sans clé, aucune information (même un message de validation) ne doit être renvoyée.

## 2026-11-27 — Numérotation des documents par entreprise (livraison 195)
- **Décision** : chaque entreprise reçoit un code court unique (`organizations.doc_code`, 3 lettres tirées de son nom, ex. SYL, puis SYL1… en cas de doublon). Les nouveaux numéros prennent la forme `PRÉFIXE-CODE-AAAA-NNNN` (ex. `FAC-SYL-2026-0001`, `TRP-SYL-2026-0001`) avec un compteur propre à chaque entreprise. Chaque entreprise règle elle-même ses préfixes.
- **Raison** : les références sont uniques sur toute la plateforme ; sans code d'entreprise, deux entreprises ne pouvaient pas avoir chacune leur propre suite de numéros (risque de collision ou de numéros partagés).
- **Risque accepté** : les numéros déjà émis gardent leur ancienne forme (rien n'est renuméroté) ; la suite de l'entreprise principale change donc de forme à partir de la mise en production.

## 2026-11-27 — Inscriptions de chauffeurs rattachées à l'entreprise du lien
- **Décision** : le formulaire public accepte un code d'entreprise (`?entreprise=CODE` dans le lien partagé par WhatsApp). La demande est enregistrée dans cette entreprise (`driver_signups.organization_id`) et n'est visible et traitable que par ses responsables. Sans code, ou code inconnu : entreprise principale (comportement actuel). Les demandes existantes sont rattachées à l'entreprise principale.
- **Risque accepté** : un chauffeur qui n'utilise pas le lien de son entreprise arrive dans l'entreprise principale ; un responsable peut alors la refuser.

## 2026-11-27 — Fichiers protégés par lien signé et temporaire
- **Décision** : photos, reçus et documents ne sont plus lisibles par leur seule adresse. Le serveur ajoute à chaque adresse renvoyée une expiration et une signature HMAC (clé `FILES_SIGNING_KEY`, sinon `JWT_ACCESS_SECRET`) ; un lien vaut 24 à 25 heures. La lecture libre du dossier `uploads` est supprimée. La base garde l'adresse nue (les signatures reçues sont retirées à l'entrée). Les logos des PDF et de l'écran sont désormais ceux de l'entreprise de l'utilisateur (auparavant : première entreprise de la plateforme).
- **Raison** : exigence de cloisonnement des pièces jointes entre entreprises ; seules les réponses déjà filtrées par entreprise et site fournissent un lien valable.
- **Risques acceptés** : (1) un lien transféré reste lisible jusqu'à son expiration ; (2) changer `JWT_ACCESS_SECRET` sans `FILES_SIGNING_KEY` invalide les liens en cours (il suffit de rouvrir la page) ; (3) une image gardée en cache hors ligne au-delà de 25 heures doit être rechargée.

## 2026-11-27 — Profils enregistrés à la création de leur premier compte
- **Constat** : la production ne contient que 11 des 15 profils ; créer un Mécanicien, un Pointeur, un Comptable ou un Responsable des opérations depuis « Utilisateurs » échouait (« Rôle introuvable »), alors que l'écran « Personnel » (/staff) les enregistrait déjà.
- **Décision** : « Utilisateurs » (création et modification) enregistre lui aussi le profil s'il manque, uniquement parmi les 15 profils prévus par l'application. Aucun profil n'est créé en production par la mise en ligne elle-même : il l'est au moment où un responsable crée le premier compte concerné.
- **Preuve** : l'intégration continue retire ces 4 profils de la base de test (situation de la production) avant tous les tests.

## 2026-11-27 — Rapport de période : dates obligatoires
- Décision : `/reports/period`, ses exports (Excel, PDF), l'envoi par e-mail et le lien WhatsApp vérifient la période (dates AAAA-MM-JJ, début avant fin) et répondent 400 avec un message en français.
- Raison : sans dates, le serveur renvoyait une erreur 500 (trouvée par le contrôle des 15 profils).
- Risque accepté : aucun pour l'interface actuelle, qui n'appelle pas ces adresses sans dates.

## 28/11/2026 — Clôture : contrôle des montants et des justificatifs
- **Décision** : plafonds communs des montants et quantités (`src/common/limits.ts`) appliqués à toutes les saisies ; prix au litre d'un plein déclaré par un chauffeur limité à 50 %–200 % du tarif central ; reçu obligatoire **présent sur le serveur** ; un même reçu ne justifie qu'une seule déclaration.
- **Raison** : un montant démesuré provoquait une erreur 500 ; un chauffeur pouvait déclarer un plein à n'importe quel prix ou citer une adresse de reçu inventée ; un même reçu pouvait servir deux fois.
- **Risque accepté** : la vérification du « reçu déjà utilisé » se fait dans le périmètre du site du chauffeur (les noms de fichiers sont aléatoires et non devinables). La fourchette de prix du carburant doit être revue si le tarif central n'est pas tenu à jour dans Paramètres.

## 28/11/2026 — Rattachement des chauffeurs
- **Décision** : un compte chauffeur ne peut être lié qu'à une fiche chauffeur du même site (et donc de la même entreprise).
- **Raison** : un administrateur d'entreprise sans site pouvait lier le compte d'un site à la fiche d'un autre site.
- **Risque accepté** : aucun.

## 28/11/2026 — Requêtes SQL directes : relecture complète et contrôle automatique
- **Décision** : relecture des 22 fichiers qui contiennent du SQL direct (non filtré par le cloisonnement automatique) ; correction de la recherche de doublons de clients, qui acceptait le site d'une autre entreprise et pouvait renvoyer les noms et téléphones de ses clients ; création de `scripts/check-raw-sql.js` (cité dans le code mais absent), exécuté en CI : tout nouveau fichier avec du SQL direct fait échouer la CI tant qu'il n'a pas été relu.
- **Raison** : le cloisonnement entre entreprises est une exigence de sécurité majeure ; ce contrôle évite qu'une faille du même type réapparaisse.
- **Risque accepté** : la liste des fichiers relus est tenue à la main ; une modification d'un fichier déjà relu n'est pas détectée automatiquement (relecture humaine nécessaire).

## 28/11/2026 — Test des modules sans test direct (functional7)
- **Décision** : ajout de `scripts/functional7.js` (transferts entre sites, rapports et exports, recherche, QR codes, signalements, licence, simulation, envoi d'e-mail de test).
- **Raison** : ces modules n'étaient vérifiés par aucun test automatique.
- **Risque accepté** : l'envoi réel d'e-mails et l'activation de licence auprès du serveur externe ne sont pas testables en CI.

## 28/11/2026 — Démarrage sur copie restaurée : test isolé et lancé à la main
- **Décision** : le test « Recette - démarrage de l'application sur copie restaurée » vit dans le dépôt privé de sauvegardes (lancement manuel uniquement). La copie est prise dans une session imposée en lecture seule par la base (`default_transaction_read_only=on`), restaurée dans une base jetable locale, et l'application démarre avec un environnement vide (pas d'e-mail, pas de licence, pas d'accès à la production). Le script `scripts/boot-copie.js` n'envoie que des lectures (GET) et n'affiche que des codes de réponse. Il est contrôlé à chaque intégration continue sur la base de test.
- **Raison** : prouver que la version livrée démarre et fonctionne sur les données réelles sans jamais écrire en production.
- **Risque accepté** : dans la copie seulement, l'obligation de changer un mot de passe provisoire est levée pour que ces comptes ouvrent leurs écrans ; la copie est détruite à la fin.

## 28/11/2026 — Version 1.0.0 et rapport final de recette
- **Décision** : la version de clôture porte le numéro 1.0.0 ; documentation finale ajoutée (guides administrateur, utilisateur, installation et exploitation, documentation technique, modules, matrice des 15 profils régénérée par la CI, rapport final de recette).
- **Raison** : mandat de clôture définitive.
- **Risque accepté** : la mise en production reste suspendue à l'accord écrit du propriétaire ; les réserves R1 à R10 du rapport final restent ouvertes.

## 2026-12-09 — Palette Pain Doré et guidage pas à pas (branche couleurs-pain-dore)
- Décision : appliquer à SYL Logistique la palette verte de Pain Doré (--navy #14612D, --gold #4FAE62, fond #F3F8F4) et ajouter un bandeau « Prochaine étape » (flèche verte, « J'ai compris », bouton « ? Aide ») sur chaque écran. La flèche ← existait déjà.
- Raison : demande écrite du DG du 09/12/2026 ; palette commune à toutes les futures applications SYL.
- Risque accepté : textes d'aide génériques pour les écrans non listés ; non testé sur appareil réel ; PAS déployé en production (nouvelle autorisation écrite requise).

## 2026-12-09 — Modèle documentaire commun SYL (rapports A4 + reçus ticket 80/58 mm)
- Décision : `src/common/doc-model.ts` = thème d'entreprise (logo, nom, coordonnées, couleur de marque, palette Pain Doré par défaut), vérification des totaux (document refusé si le total ne correspond pas aux lignes), ticket continu 80/58 mm. Reçu : `GET /sales/payments/:id/receipt?format=80|58` (A4 par défaut, inchangé). Couleurs des PDF existants alignées sur la palette.
- Raison : règle permanente du DG (09/12/2026) : mêmes documents pour toutes les applications, identité propre à chaque entreprise, jamais le logo d'une autre.
- Risque accepté : non compilé en entier ici (téléchargement Prisma bloqué) ; seul le modèle est testé ; pas de test sur imprimante thermique réelle ; pas encore de QR sur le ticket ni de bouton d'impression dans l'interface ; Pain Doré et rapports A4 non migrés. Pas déployé.
- 09/12/2026 (suite) : bouton « Ticket / Imprimer » sur les factures encaissées (choix 80 mm, 58 mm ou A4 ; imprimer ou PDF ; flèche « ← Retour »). Non testé sur appareil réel ni sur imprimante. Cache v168. Non déployé.
- 09/12/2026 (suite) : QR de vérification sur le ticket (numéro | date | montant), testé en PDF 80 mm ; non compilé en entier (Prisma bloqué). Non déployé.
- 09/12/2026 (suite) : rapport A4 commun `reportPdf` (bandeau d'entreprise avec logo, titre, tableaux adaptés, ligne de totaux, pied de page « Page x / y », sans signature « by SYL » sur les documents). Rapport commercial migré dessus ; ses données et calculs n'ont pas changé. Le ticket n'utilise plus le logo SYL de repli : sans logo d'entreprise, pas de logo. Testé en PDF avec données fictives (3 pages, rendu relu) ; non compilé en entier ni testé avec la vraie base. Autres rapports (carburant, stock, chauffeurs…) à migrer. Non déployé.
- 09/12/2026 (suite) : rapports journalier, missions et de période (export.service) migrés vers `reportPdf` : logo/coordonnées de l'entreprise, même contenu et mêmes chiffres, pied de page numéroté, bloc signature. Remplacement des signes non dessinables (→, espaces fines) pour tous les PDF du modèle. Testé avec données fictives (rendu relu, texte vérifié) ; non testé avec la vraie base. Restent en mise en page d'origine (déjà bandeau + logo, couleurs alignées) : fiche de bord, bon de sortie, état des besoins, achats, demandes de prix. Non déployé.
- 11/12/2026 : les derniers documents passent au modèle commun (A4, bandeau aux couleurs et coordonnées de l'entreprise, filet vert, pied de page « Page x / y », plus aucune mention « by SYL » ni logo SYL de repli) : fiche de bord, bon de sortie, état des besoins, bon de commande, bon de réception, demande de prix, facture client, devis/commandes/bons de livraison/reçus commerciaux. Le contenu, les chiffres et les signatures de chaque document ne changent pas.
- 11/12/2026 : montant final écrit en chiffres avec « francs guinéens » puis en toutes lettres (règle du DG du 10/12) sur le ticket 80/58 mm, la facture, le bon de commande et le reçu de paiement A4 (`nombreEnLettres` dans doc-model.ts, testé de 0 à 3 milliards, y compris 21, 71, 80, 200, 80 000).
- Risque accepté : vérifié seulement en syntaxe ici (paquets du projet non installés) ; compilation complète et tests à faire par la CI ; rendu des PDF à relire ; pas de test sur imprimante réelle. Non déployé.

## 11/12/2026 — Préparation à la commercialisation (branche commercialisation)
- **Décision 1 — Création d'une entreprise cliente depuis l'application** : nouvel écran Paramètres → « Nouvelle entreprise cliente », visible seulement pour un Super administrateur dont l'adresse figure dans `PLATFORM_OWNER_EMAILS` (sinon 404). Routes `GET /platform/owner` et `POST /platform/organizations/owner` ; la création s'exécute hors du cloisonnement de la session (`requestContext.exit`) et ne crée que l'entreprise, son premier site et son Super administrateur (mot de passe provisoire). L'accès par clé `PLATFORM_ADMIN_KEY` reste inchangé.
  - Raison : le propriétaire ne doit pas manipuler de clé technique ; aujourd'hui aucune entreprise cliente ne peut être créée en production (variable absente).
  - Risque accepté : la sécurité repose sur le compte du propriétaire (mot de passe, appareil autorisé). Tests ajoutés dans functional6 (propriétaire reconnu, autre Super administrateur refusé, entreprise créée distincte et invisible pour le propriétaire).
- **Décision 2 — E-mails par l'API HTTPS de Brevo** (`BREVO_API_KEY` + `MAIL_FROM`, prioritaire sur SMTP). Raison : l'hébergement gratuit bloque les ports SMTP, aucun e-mail ne partait (codes de récupération). Risque accepté : non testé en CI contre Brevo (pas de clé de test) ; à vérifier avec « E-mail de test » une fois la clé posée.
- **Décision 3 — Règles du DG appliquées à SYL Logistique** : logo Mokonzi MultiServices + « by SYL » sur la page de connexion (logo visible), en bas du tableau de bord (fixe, une seule fois), dans l'application chauffeur et l'écran de licence ; plus aucune mention « Réalisé par Syllogistique ». Jamais sur les documents. Progression « Plus que N champs », coches vertes et « Validé » sur l'inscription chauffeur, l'invitation (création du mot de passe) et la nouvelle entreprise cliente. Formulaire de connexion reconnu par le téléphone (enregistrement du mot de passe). Cache hors ligne v169.
- Non déployé. À la mise en ligne, avec l'accord du DG : poser `PLATFORM_OWNER_EMAILS` (son adresse de connexion) et, pour les e-mails, `BREVO_API_KEY` + `MAIL_FROM` sur Render.

## 11/12/2026 — Nom officiel : SYL-LOGISTIQUE
- Demande écrite de M. Sylla : le nom officiel de la plateforme est **SYL-LOGISTIQUE** (avec le tiret), partout, sans deuxième appellation.
- Fait : textes visibles de l'application (connexion, tableau de bord, espace chauffeur, menus, paramètres), manifestes des espaces, site de vente, e-mails et messages envoyés, rapports A4, fiches et documents PDF/Excel, titre de l'API.
- Les anciennes écritures déjà enregistrées (« SYLLOGISTIQUE », « SYL LOGISTIQUE ») s'affichent automatiquement « SYL-LOGISTIQUE » (fonction `displayName` côté serveur, `brandFixName` côté application) : aucune donnée de la base n'est modifiée.
- Inchangés volontairement : logo existant, adresses et identifiants techniques (service Render, dépôt GitHub, base Neon, clés du stockage local, adresses de connexion de test).

## 11/12/2026 — Plus de photos de test dans les espaces
- Demande de M. Sylla : enlever de tous les départements (chauffeur, RH, responsables…) les images avec des personnes ; l'entreprise cliente voit ses propres informations ; SYL-LOGISTIQUE et Mokonzi restent seulement en petit, en bas.
- Fait : images de départements désactivées (`SPACE_VISIBLE = {}`) et fichiers retirés (`public/logos/*.webp` des départements, `public/icons/*`). Icône d'installation sur le téléphone = logo SYL-LOGISTIQUE pour tous les espaces.
- Rond du profil : photo que la personne met elle-même dans son Profil, sinon son initiale (déjà en place ; chacun peut supprimer sa photo).
- Entreprise cliente sans logo : son initiale en haut à la place du logo SYL-LOGISTIQUE.
- Les photos de profil déjà enregistrées dans la base en ligne ne sont pas effacées par ce changement (données) : à retirer par la personne dans Profil, ou par nous avec l'accord écrit de M. Sylla.

## 11/12/2026 — Barre du haut allégée
- Demande de M. Sylla : barre du haut trop chargée. Plus de logo SYL-LOGISTIQUE ni d'étiquette « SYL DRIVER / SYL DASHBOARD » en haut, dans aucun espace ; seul le logo que l'entreprise cliente a mis elle-même peut s'y afficher, avec le rond du profil.
- SYL-LOGISTIQUE se reconnaît à un seul endroit discret : la signature fixe tout en bas (petit logo SYL-LOGISTIQUE · by Mokonzi MultiServices), plus le logo de la page de connexion à l'ouverture.
- Menu latéral : nom de l'entreprise seul quand elle n'a pas de logo.

## 11/12/2026 — Réorganisation des espaces (moins de dossiers, moins de clics)
- Demande de M. Sylla : application simple, moins d'onglets et de sous-menus, regroupement par métier, écran adapté à chaque rôle, chiffres en noir/gris foncé, « Retour » écrit partout. Pas de reconstruction.
- Menus : Direction générale 7 dossiers → 5 (21 rubriques au lieu de 33) ; Responsable logistique 8 → 5 (22 au lieu de 29) ; Gestionnaire de stock 7 → 4 (9 au lieu de 11, « Nouvelle entrée / Nouvelle sortie » en premier). Les autres rôles avaient déjà 2 à 4 dossiers : inchangés.
- Une seule entrée pour les écrans à onglets : Stock, Carburant, Chauffeurs (camion, véhicule de service, archives), Personnel (onglets Ressources humaines réactivés : `RH_BAR = true`).
- Aucun écran retiré : chaque ancienne rubrique reste accessible, directement ou par un onglet. Droits, comptes, données et règles inchangés (seule la configuration du menu côté application change).
- Chiffres des tableaux de bord en gris très foncé (#1F2A24), libellés en gris, vert pour les indicateurs « OK ». Boutons de retour du haut : « ← Retour » écrit.

## 12/12/2026 — Master : « Mes abonnés » raccordés en lecture seule (Pain Doré, Éternel Délice, futurs clients)
- Décision : table master_subscribers (fiche, abonnement, responsable) + lecture en direct de chaque application par une fonction
  public.syl_master_apercu(cle) installée une fois dans la base Supabase du client (comptes, rôles, dernières connexions, nombre de saisies,
  responsable). Aucune table, aucun compte, aucune donnée du client n'est modifié ; l'application du client n'est pas touchée.
- Clé : une clé par abonné, calculée par HMAC à partir de MASTER_LINK_SECRET (variable Render, jamais dans le code) ; la base du client
  ne garde que son empreinte SHA-256. Révocation : changer MASTER_LINK_SECRET ou supprimer la fonction chez le client.
- Inscription automatique : POST /v1/abonnes/inscription protégé par MASTER_SIGNUP_KEY (formulaire en ligne ou paiement confirmé) ;
  renvoie le code de raccordement à installer dans la base du nouveau client.
- Guidage : alertes par abonné (panne, raccordement, abonnement à définir ou proche de la fin, client inactif) et « À faire maintenant ».
- Réveil : le Master se visite lui-même toutes les 10 min de 6 h à 23 h (MASTER_KEEPALIVE, heure de Conakry = UTC). La nuit il dort,
  pour garder des heures gratuites Render (750 h/mois partagées entre les services gratuits).
- Pas d'argent des clients dans le Master (chiffre d'affaires confidentiel, réservé au patron) : seulement l'activité (nombre de saisies).
- Risque accepté : la clé publique Supabase de chaque client est dans le code du Master (elle est déjà publique dans son application).

## 12/12/2026 — Master : abonnements des abonnés (étape 1) et catalogue tarifaire par secteur
- Essai de 14 jours, accordé une seule fois. Un abonnement ne devient actif que par un paiement **confirmé** dans le Master (jamais sur la déclaration du client, ni par l'inscription en ligne, même marquée « payé »). Plus tard, la confirmation pourra venir d'un prestataire de paiement vérifié.
- Tarifs : catalogue par secteur d'activité (table `master_sectors`) × durées (`master_plans`, réduction en %). Prix = mensuel × mois − réduction, arrondi au franc. Grille de lancement du 12/12 : dépôts 200 000, magasins 230 000, boutiques 380 000, boutique en ligne 480 000, logistique « à partir de » 1 000 000, minier sur devis, restaurants « Bientôt disponible » ; 6 mois −10 %, 12 mois −15 %. **Enregistrée en brouillon** : ni montrée aux prospects (`GET /v1/catalogue` ne montre que les secteurs validés), ni appliquée aux clients tant que le propriétaire ne l'a pas validée dans le Master.
- Prix propre à un client (`custom_monthly_price`) : prioritaire ; obligatoire pour « sur devis » et « à partir de ». Pain Doré et Éternel Délice : aucun secteur ni tarif appliqué (décision du propriétaire en attente).
- Paiement pendant l'essai : la période payée commence après la fin de l'essai. Rappels J-7, 72 h, J+5 sans doublon ; tolérance 7 jours ; décision du propriétaire à 3 mois d'impayés ; arrêt demandé = accès jusqu'à la fin payée. Tout est historisé (`master_sub_events`, `master_sub_messages`, journal d'audit).
- Messages au client : seulement par un canal réellement configuré (e-mail Brevo) ; sinon gardés « non envoyés » dans l'historique.
