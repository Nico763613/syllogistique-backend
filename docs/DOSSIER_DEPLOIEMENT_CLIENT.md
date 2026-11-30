# Dossier de déploiement — un client = un serveur dédié + une base dédiée

SYL Logistique 1.0.1-rc1 · rédigé le 30/11/2026 · MOKONZI MULTISERVICES

Ce document décrit l'installation reproductible d'un nouveau client. Il ne contient **aucun secret** : chaque mot de passe et chaque clé se saisit directement dans Neon ou Render, par la personne autorisée, jamais dans un message ni dans un document.

## 1. Architecture retenue (décision de la direction)

| Élément | Par client | Où |
|---|---|---|
| Base de données | Un **projet Neon** séparé (pas une branche d'un projet partagé), région Francfort | `aws-eu-central-1` |
| Compte d'accès de l'application | Rôle `syl_app` **créé en SQL** : pas superutilisateur, pas de création de bases ni de rôles, propriétaire de sa seule base | Neon |
| Compte d'administration | Rôle créé par Neon (membre de `neon_superuser`) : réservé à Mokonzi pour l'installation, **jamais utilisé par l'application** | Neon |
| Serveur | Un **service web Render** séparé, image Docker du dépôt, déploiement automatique **désactivé** | Render, Francfort |
| Secrets | Propres au client, générés pour lui seul ; jamais réutilisés d'un client à l'autre | Variables Render |
| Sauvegarde | Copie quotidienne chiffrée de **sa** base (dépôt de sauvegardes, une tâche par client) | GitHub privé |

Le multi-entreprise sur un même serveur (PR #195) **n'est pas utilisé commercialement** tant qu'il n'est pas fusionné et validé.

## 2. Installation d'un nouveau client (environ 45 minutes)

### 2.1 Base de données (Neon)
1. Créer un projet `syl-<client>` : région **AWS Europe Central 1 (Frankfurt)**, Postgres 16, base `syl`.
2. Dans l'éditeur SQL du projet (base `syl`), exécuter le bloc ci-dessous. Le mot de passe est choisi et tapé par la personne qui installe ; il n'est noté nulle part ailleurs que dans la variable Render `DATABASE_URL`.
   ```sql
   CREATE ROLE syl_app LOGIN PASSWORD '<mot de passe long et aléatoire>'
     NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 20;
   GRANT syl_app TO CURRENT_USER;
   ALTER DATABASE syl OWNER TO syl_app;
   REVOKE ALL ON DATABASE syl FROM PUBLIC;
   GRANT CONNECT, TEMPORARY ON DATABASE syl TO syl_app;
   ```
   Pour le pilote `syl-pilote-demo`, tout est déjà fait **sauf le mot de passe**. Il suffit d'exécuter :
   `ALTER ROLE syl_app WITH LOGIN PASSWORD '<mot de passe>';`
3. Adresse de connexion à composer (hôte direct, sans « -pooler ») :
   `postgresql://syl_app:<mot de passe>@<hôte du projet>/syl?sslmode=require`

### 2.2 Serveur (Render)
1. New → Web Service → dépôt `Nico763613/syllogistique-backend`, **branche ou étiquette de la version validée**, runtime Docker, région **Frankfurt**, Auto-Deploy **Off**.
2. Offre : **Starter** pour un client réel (pas de mise en veille) ; Free seulement pour une démonstration.
3. Settings → Health Check Path : `/health`.
4. Environment : voir le § 3. Utiliser le bouton **Generate** de Render pour chaque secret.
5. Manual Deploy. Au premier démarrage sur base vide, le journal affiche « Base neuve : initialisation. », puis le compte `admin@syllogistique.local` est créé. Son mot de passe est celui de `SEED_ADMIN_PASSWORD` ; il doit être changé à la première connexion.
6. Après la première connexion réussie, **supprimer** la variable `SEED_ADMIN_PASSWORD`.

### 2.3 Vérifications (à cocher)
- [ ] `https://<service>.onrender.com/health` répond `{"status":"ok"}`.
- [ ] Connexion admin, puis changement de mot de passe imposé.
- [ ] Le journal ne contient aucun avertissement sur les secrets (longueur, valeurs identiques).
- [ ] Un redémarrage affiche « Base existante : pas d'initialisation. ».
- [ ] La sauvegarde quotidienne de cette base est configurée, et une première copie a été restaurée avec succès (§ 5).
- [ ] Le protocole téléphones (`docs/PROTOCOLE_TEST_TELEPHONES.md`) a été passé.

### 2.4 Paramétrage du client
Suivre le dossier d'installation client (étapes 2 à 8) : identité, sites, véhicules, utilisateurs et profils, formation, procès-verbal de mise en service.

## 3. Variables d'environnement

| Variable | Obligatoire | Valeur | Remarque |
|---|---|---|---|
| `DATABASE_URL` | Oui | Adresse du § 2.1, avec le rôle `syl_app` | Jamais le rôle d'administration |
| `JWT_ACCESS_SECRET` | Oui | Generate (Render) | Au moins 32 caractères, propre au client |
| `JWT_REFRESH_SECRET` | Oui | Generate (Render) | Différent du précédent |
| `FILES_SIGNING_KEY` | Conseillée | Generate | Signature des liens de fichiers |
| `RESET_CODE_SECRET` | Conseillée | Generate | Codes de récupération du mot de passe |
| `SEED_ADMIN_PASSWORD` | Au premier démarrage | Choisie par l'installateur | À supprimer après la première connexion |
| `NODE_ENV` | Oui | `production` | |
| `PORT` | Oui | `3000` | |
| `JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` | Non | `15m` / `30d` | |
| `CORS_ORIGINS` | Non | Vide | En production, vide = aucun autre site autorisé (l'application est servie sur `/app/`) |
| `MASTER_URL`, `MASTER_PUBLIC_KEY` | Non | Console de licences | Sans elles, la licence n'est pas contrôlée |
| `PLATFORM_ADMIN_KEY` | Non | Ne pas définir | Sert au multi-entreprise, non commercialisé |
| `SMTP_*`, `MAIL_FROM` | Non | Fournisseur d'e-mail | L'envoi d'e-mails n'est pas encore vérifié |
| `ENABLE_DOCS` | Non | Ne pas définir | La documentation de l'API reste fermée en production |

## 4. Mise à jour d'un client
1. La nouvelle version a une CI verte, avec les 4 jobs : build, master, smoke, installation-neuve.
2. Faire une sauvegarde manuelle de la base du client et noter l'heure (`docs/SAUVEGARDE.md` § 5.1).
3. Render → service du client → Settings → branche ou étiquette de la nouvelle version → Manual Deploy.
4. Vérifier `/health`, se connecter, contrôler un écran par profil principal.
5. Noter la version, la date et le résultat dans la fiche du client.

## 5. Sauvegarde et restauration du client
- **Mécanisme** : celui du dépôt `syllogistique-sauvegardes-` (copie, chiffrement CMS AES-256 par clé publique, conservation 30 jours), avec une tâche par client.
- **Preuve de la chaîne complète** : `scripts/backup-roundtrip.sh`, exécuté à chaque CI. Il fait la copie, le chiffrement, le contrôle que la copie chiffrée est illisible, le déchiffrement (empreinte identique), la restauration dans une base neuve, puis la comparaison du nombre de lignes et de l'empreinte du contenu de chaque table.
- **Test réel avec la clé du client** : une fois à l'installation, puis chaque trimestre. La personne qui détient la clé privée suit `docs/SAUVEGARDE.md` § 5.3, sur une base de test, jamais sur la base du client.

## 6. Retour arrière
1. **Application** : Render → Events → déploiement précédent → Rollback (5 à 10 min). La base n'est pas touchée.
2. **Migrations** (si la base pose problème) : `node dist/migrations/cli.js down <numéro>`, une à une (`docs/DEPLOIEMENT_ET_RETOUR_ARRIERE.md` § 6.2).
3. **Base** (dernier recours, accord écrit du client) : retour dans le temps Neon (moins de 6 h sur l'offre gratuite), sinon copie quotidienne restaurée (`docs/SAUVEGARDE.md` § 5.2 et § 5.3).

## 7. Serveur de démonstration du pilote (état au 30/11/2026)

| Élément | Valeur | État |
|---|---|---|
| Projet Neon | `syl-pilote-demo` (`sparkling-bonus-25845188`), Francfort, Postgres 16, base `syl` | Créé |
| Rôle application | `syl_app` : non superutilisateur, sans création de bases ni de rôles, propriétaire de `syl` | Créé, **sans mot de passe** (connexion impossible tant que la direction ne l'a pas défini) |
| Service Render | `syl-pilote-demo` (`srv-dc6eg9d6e07s73dndm10`), Francfort, Free, Auto-Deploy Off, branche `claude/finalisation-pilote` | Créé ; le premier déploiement échoue faute de secrets (attendu) |
| Adresse | `https://syl-pilote-demo.onrender.com` | Active après les gestes de la direction |
| Données | Aucune donnée réelle | Données fictives uniquement |
