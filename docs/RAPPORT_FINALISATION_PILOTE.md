# Rapport de finalisation technique — SYL Logistique, préparation du pilote

À l'attention de la direction de MOKONZI MULTISERVICES · 30/11/2026

**Règles respectées pendant toute la mission :**
- production non modifiée (toujours sur `e739bfa`) ;
- PR #195 non fusionnée ;
- aucune donnée supprimée ;
- aucun secret écrit ou lu par Claude ;
- aucune dépense engagée.

Tout le travail est sur la branche `claude/finalisation-pilote`, partie de `732363e` (= `v1.0.0` + correctif du cache).

## Verdict

### PRÊT SOUS RÉSERVES — pour un pilote avec des données fictives
Le code candidat est stable : la CI est verte sur ses 5 jobs (voir D). L'installation est reproductible, et la sauvegarde est prouvée de bout en bout.

### NON PRÊT — pour des données réelles de client
Quatre réserves bloquantes restent à lever, et elles dépendent de la direction (voir « Réserves » à la fin) :
1. activer le serveur du pilote ;
2. passer les tests sur téléphones réels ;
3. déchiffrer une sauvegarde avec la vraie clé privée ;
4. activer la sauvegarde quotidienne du pilote.

---

## A. Rapport technique

### A.1 État constaté avant intervention (audit)
| Élément | Constat |
|---|---|
| Production | `e739bfa` (fusion PR #194), déploiement automatique coupé |
| Version exploitable | `3efba18`, étiquette `v1.0.0` (code identique à `4b24462`, CI verte) |
| Correctif du cache | `732363e`, local et non publié : le service worker ne garde plus les réponses de l'API |
| PR #195 | Brouillon, ouverte, fusionnable, 28 commits, 114 fichiers ; **non fusionnée** |
| Dépendances | NestJS 10, Prisma 5.22, Node 20 (image) / 22 (tests) |
| Migrations | Pas de migrations Prisma : schéma par `prisma db push`, puis 5 migrations SQL numérotées au démarrage (`src/migrations`) |
| Tests | CI en 3 jobs : 568 contrôles, 15 profils, interface par clics (Chrome) |
| Mode hors ligne | **Application chauffeur seulement.** Les écrans du bureau fonctionnent en ligne (brouillons gardés). Un écran affirmait à tort qu'une « application Flutter » existait. |

### A.2 Travaux réalisés (commits sur `claude/finalisation-pilote`)
| Commit | Travail |
|---|---|
| `732363e` | Cache de l'application : les données de l'API ne sont plus gardées sur le téléphone (repris tel quel) |
| `80f5fdf` | Plus de mot de passe dans le code ; CORS fermé par défaut en production ; file hors ligne séparée par chauffeur ; texte trompeur corrigé ; test de sauvegarde en CI |
| `8943df4` | Le seed n'affiche plus de mot de passe |
| `5828676` | Installation reproductible : base neuve initialisée au premier démarrage, base existante jamais modifiée ; job CI « installation-neuve » |
| `d3646d7` | Dossier de déploiement par client ; protocole téléphones mis à jour |
| `de21567`, `d8183a2`, `2915750`, `468ed1d` | Sauvegarde : outils de la même version que la base, commande identique à la production, modèle de tâche par client, job CI dédié |
| (dernier) | Rapport, journal des décisions, documentation |

### A.3 Anomalies corrigées
| # | Anomalie | Gravité | Correction |
|---|---|---|---|
| 1 | Mot de passe administrateur par défaut écrit dans le code, le README et DEPLOY.md, identique pour toute installation | Élevée | `SEED_ADMIN_PASSWORD` ou mot de passe aléatoire ; changement imposé à la première connexion |
| 2 | CORS ouvert à tous les sites si `CORS_ORIGINS` est oublié | Moyenne | En production : aucun autre site autorisé par défaut |
| 3 | Téléphone partagé : les saisies hors ligne du chauffeur A pouvaient partir sous le compte du chauffeur B | Élevée | File séparée par chauffeur, reprise de l'ancienne file |
| 4 | `render.yaml` : sur une base neuve, aucune table créée (`prisma migrate deploy` sans migrations) | Bloquante pour un nouveau client | `scripts/demarrage.sh` |
| 5 | Cache de l'application gardant des données de l'API (une personne pouvait voir celles d'une autre) | Élevée | `732363e` + version de cache v168 |
| 6 | Copie faite en PostgreSQL 18 impossible à restaurer sur une base 16 (constaté en CI) | Moyenne | Outils de la version de la base ; modèle de sauvegarde par client |
| 7 | Écran Synchronisation : promesse d'une application Flutter inexistante | Faible | Texte exact |

### A.4 Anomalies restantes
| # | Anomalie | Gravité | Proposition |
|---|---|---|---|
| R1 | Production : rôle unique `neondb_owner`, trop puissant, même mot de passe sur les 10 branches | Élevée | Ne concerne pas le pilote (projet séparé). Pour la production : demande distincte |
| R2 | Master : déploiement automatique encore actif sur `main` | Moyenne | Geste D1 (le couper) |
| R3 | Envoi d'e-mails non vérifié | Moyenne | Configurer un fournisseur et tester sur le pilote |
| R4 | Jeton d'accès encore valable au plus 15 min après la déconnexion | Faible | Accepté (standard) |
| R5 | Lien de fichier transférable pendant 24 h | Faible | Accepté |
| R6 | Mode hors ligne limité à l'application chauffeur | Information | Documents commerciaux corrigés |
| R7 | Pas d'audit de sécurité externe | Moyenne | À prévoir dès les premiers revenus |

---

## B. Rapport de sécurité

| Contrôle | Méthode | Résultat |
|---|---|---|
| Secrets dans le code | Recherche dans le dépôt | 1 mot de passe trouvé, retiré. Aucune clé ni adresse de base dans le code |
| Secrets JWT | Lecture de `src/main.ts` | Démarrage refusé s'ils sont absents ; alerte s'ils sont courts ou identiques |
| CORS | Code + test CI (origine inconnue) | Fermé par défaut en production (prouvé : aucun en-tête d'autorisation renvoyé) |
| Sessions | Lecture du code + tests CI (`functional5`) | Jeton de 15 min, renouvellement révoqué à la déconnexion, compte suspendu bloqué tout de suite |
| Droits des 15 profils | CI `profils15` (vérifiés côté serveur) | Réussi |
| Cloisonnement des données | CI `functional6` + contrôle des requêtes SQL directes | Réussi |
| Liens de fichiers | Lecture de `src/uploads/file-links.ts` | Signés (HMAC), noms aléatoires, expiration 24 h |
| Anti-force brute | CI `smoke` | 429 après trop d'essais |
| Base du pilote | Requête sur les droits du rôle | `syl_app` : ni superutilisateur, ni création de bases ou de rôles, ni contournement des règles d'accès ; propriétaire de sa seule base |
| Téléphone partagé | Revue du code | File chauffeur cloisonnée (corrigé). **Non testé sur un vrai téléphone** |

**Risques résiduels :** R1, R3, R7, ainsi que les tests sur téléphones réels non faits.

---

## C. Rapport de sauvegarde

| Preuve | Résultat | Où |
|---|---|---|
| Création | Copie de 244 848 octets d'une base de test remplie par les circuits métier | CI, job « sauvegarde », run 46350745752 |
| Chiffrement | CMS AES-256, **commande identique** à la sauvegarde quotidienne de production ; la copie chiffrée est illisible sans la clé | Même run |
| Déchiffrement | Réussi ; empreinte SHA-256 identique à la copie d'origine | Même run |
| Restauration | Base neuve et isolée, outils PostgreSQL 16.16 = serveur 16.16 | Même run |
| Comparaison | **101 tables, nombre de lignes et empreinte du contenu identiques** avant et après | Même run |
| Sauvegarde quotidienne de production | 81/81 tables restaurées (constat du 28/11) | Dépôt `syllogistique-sauvegardes-` |

**Limites honnêtes :**
- La CI utilise une **clé jetable**. Le déchiffrement d'une vraie copie de production, avec la clé privée que seule la direction détient, **n'a pas encore été fait** (environ 10 min sur un ordinateur, `docs/SAUVEGARDE.md` § 5.3).
- La sauvegarde quotidienne **du pilote** n'est pas encore active. Le modèle est prêt (`deploy/sauvegarde-client.yml`) et attend le secret `DATABASE_URL_PILOTE`.

---

## D. Rapport de tests

CI de la branche `claude/finalisation-pilote`, run 46350745752 :

| Job | Contenu | Résultat |
|---|---|---|
| build | Compilation, validation du schéma, interface, requêtes SQL directes relues | Réussi |
| master | Console des licences, sur vraie base | Réussi |
| installation-neuve | Image Docker sur base vide ; santé ; 15 rôles ; changement de mot de passe imposé ; CORS fermé ; redémarrage sans réinitialisation | Réussi |
| sauvegarde | Chaîne complète (C) | Réussi |
| smoke | Circuits métier : véhicules, chauffeurs, missions, carburant (photo, doublons), stock, inventaires, achats, ventes, caisse, dépenses, entretien, pannes, HSE, exports ; sessions ; multi-sites ; 15 profils ; interface par clics et par rôles ; démarrage sur copie ; migrations aller-retour ; sauvegarde ; audit comptable | **Réussi** (job 141623449313) |

**Tests non effectués :**
- Téléphones réels : protocole prêt (`docs/PROTOCOLE_TEST_TELEPHONES.md`, 28 lignes, dont l'Android d'entrée de gamme et le téléphone partagé).
- Mode hors ligne sur un vrai réseau instable.
- Envoi réel d'e-mails.
- Serveur du pilote en fonctionnement (en attente des secrets).

---

## E. Dossier de déploiement
`docs/DOSSIER_DEPLOIEMENT_CLIENT.md` : architecture, installation pas à pas, variables d'environnement, mise à jour, retour arrière, état du pilote.
Fichiers associés :
- `scripts/demarrage.sh` ;
- `scripts/backup-roundtrip.sh` ;
- `deploy/sauvegarde-client.yml` ;
- `render.yaml`.

---

## F. Version candidate
| Élément | Valeur |
|---|---|
| Branche | `claude/finalisation-pilote` |
| Commit final | voir le message d'accompagnement (dernier commit de la branche) |
| Étiquette proposée | `v1.0.1-rc1` (Claude n'a pas le droit de créer d'étiquette : geste de la direction, comme pour `v1.0.0`) |
| Base | `v1.0.0` + 11 commits, tous documentés dans `decisions.md` |
| Fusion dans `main` | **Non faite** : décision de la direction |

---

## Réserves et gestes de la direction (dans l'ordre)
1. **Activer le serveur du pilote (environ 10 min, depuis le téléphone)** :
   - Neon → projet `syl-pilote-demo` → SQL Editor (base `syl`) : `ALTER ROLE syl_app WITH LOGIN PASSWORD '<mot de passe>';`
   - Render → `syl-pilote-demo` → Environment : `DATABASE_URL`, `SEED_ADMIN_PASSWORD`, puis **Generate** pour `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `FILES_SIGNING_KEY` et `RESET_CODE_SECRET` ;
   - Settings → Health Check Path `/health` ;
   - Manual Deploy.
2. **Créer l'étiquette `v1.0.1-rc1`** sur le dernier commit de la branche.
3. **Activer la sauvegarde du pilote** : copier `deploy/sauvegarde-client.yml` dans le dépôt de sauvegardes et créer le secret `DATABASE_URL_PILOTE`.
4. **Déchiffrer une copie réelle** avec la clé privée, une fois (§ 5.3).
5. **Passer le protocole téléphones** sur 2 ou 3 appareils, dont l'Android d'entrée de gamme.
6. **Décision financière** : passer le serveur du pilote en offre Starter (environ 7 $ par mois) avant d'y mettre des données réelles.

Une fois les gestes 1 à 5 faits et les lignes 10 à 22 du protocole réussies, le verdict pourra passer à **PRÊT POUR LE PILOTE**. La décision de déploiement et de commercialisation appartient à la direction.
