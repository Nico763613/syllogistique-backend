# Protocole de test sur vrais téléphones (Android et iPhone)

À faire **sur le serveur de démonstration du pilote** (`syl-pilote-demo`), avec des données fictives, jamais sur des données réelles.

**Matériel :**
- **Téléphone 1 (obligatoire)** : Android d'entrée de gamme (2 à 3 Go de mémoire, par exemple un Tecno, un Itel ou un Samsung série A d'entrée de gamme), Chrome à jour.
- **Téléphone 2 (obligatoire)** : un second Android, ou un iPhone avec Safari.
- **Téléphone 3 (conseillé)** : un iPhone si les deux premiers sont des Android.

**Comptes à préparer** (créés par l'administrateur du pilote) :
- deux chauffeurs (A et B) ;
- un gestionnaire de flotte ;
- un magasinier ;
- un compte limité au site 2.

**Pour chaque ligne :** noter OK ou NON OK, avec une capture d'écran si le résultat est NON OK. Remplir aussi la colonne « Réseau » : 4G, 3G, wifi ou mode avion.

**État au 30/11/2026 : aucun de ces tests n'a encore été fait sur un téléphone réel.**

## 1. Installation et premier accès
| # | Action | Résultat attendu |
|---|--------|------------------|
| 1 | Ouvrir l'adresse de test dans Chrome (Android), puis dans Safari (iPhone) | La page de connexion s'affiche en moins de 5 s en 4G (compter jusqu'à 60 s au premier appel si le serveur gratuit était en veille) |
| 2 | Ajouter à l'écran d'accueil (Android : menu ⋮ → « Installer » ; iPhone : Partager → « Sur l'écran d'accueil ») | L'icône SYL apparaît et l'application s'ouvre en plein écran |
| 3 | Se connecter avec un compte créé par le menu Utilisateurs | L'écran « Changer votre mot de passe » s'impose avant toute donnée |
| 4 | Changer le mot de passe, puis se reconnecter | Accès normal au tableau de bord |

## 2. Mot de passe oublié
| # | Action | Résultat attendu |
|---|--------|------------------|
| 5 | Écran de connexion → « Mot de passe oublié ? » → saisir l'e-mail | Message général « Si ce compte existe… » |
| 6 | L'administrateur ouvre Utilisateurs → « Code de récupération » | Un code à 6 chiffres s'affiche, valable 15 min |
| 7 | Saisir un faux code | « Code incorrect. Essais restants : 4 » |
| 8 | Saisir le bon code et un nouveau mot de passe | Mot de passe changé, connexion possible |
| 9 | Réessayer le même code | Refusé |

## 3. Application chauffeur hors connexion
| # | Action | Résultat attendu |
|---|--------|------------------|
| 10 | Chauffeur A, téléphone en mode avion : enregistrer un plein de carburant avec la photo du reçu | Enregistré « en attente d'envoi » ; la pastille indique « Hors ligne · 1 » |
| 11 | Toujours hors ligne : démarrer puis terminer une mission (kilométrage) | Les deux opérations sont en attente, et l'écran reste cohérent |
| 12 | Réactiver le réseau | Les opérations partent seules ; la pastille indique « Synchronisé » |
| 13 | Au bureau : vérifier le plein et la mission | Visibles, attribués au chauffeur A, avec la photo lisible |
| 14 | Refaire le plein avec la même photo de reçu | Refusé : reçu déjà utilisé |
| 15 | Saisir un prix au litre très éloigné du tarif | Refusé ou signalé, avec la raison affichée |

## 4. Téléphone partagé entre deux chauffeurs (correctif du 30/11)
| # | Action | Résultat attendu |
|---|--------|------------------|
| 16 | Chauffeur A, en mode avion : enregistrer un plein. Se déconnecter et accepter de garder la saisie | La saisie reste sur le téléphone |
| 17 | Chauffeur B se connecte sur le même téléphone (le responsable accepte l'appareil si nécessaire), réseau actif | B ne voit **pas** la saisie de A, et rien n'est envoyé sous le compte de B |
| 18 | B se déconnecte, A se reconnecte | La saisie de A réapparaît, puis elle est envoyée sous le compte de A |

## 5. Écrans du bureau sans réseau
| # | Action | Résultat attendu |
|---|--------|------------------|
| 19 | Gestionnaire de flotte : commencer un formulaire, puis passer en mode avion | Le bandeau « Hors connexion » s'affiche ; l'envoi échoue proprement, sans perte |
| 20 | Rouvrir le formulaire après le retour du réseau | Le brouillon est proposé ; l'envoi réussit |

## 6. Données d'un autre utilisateur (correctif du cache, 30/11)
| # | Action | Résultat attendu |
|---|--------|------------------|
| 21 | Magasinier connecté : ouvrir la liste du stock. Se déconnecter. Le compte limité au site 2 se connecte sur le même téléphone, puis passe en mode avion | Aucune donnée vue par le magasinier n'est affichée |
| 22 | Compte limité au site 2 : consulter véhicules, stock, clients | Rien du site 1 n'apparaît |

## 7. Confort d'usage et performances
| # | Point à vérifier | Résultat attendu |
|---|------------------|------------------|
| 23 | Rotation de l'écran, petit écran | Rien ne déborde ; les boutons sont lisibles et assez grands |
| 24 | Clavier ouvert sur un formulaire | Le champ actif reste visible |
| 25 | Export PDF et Excel, partage WhatsApp | Le fichier s'ouvre et se partage |
| 26 | Fermer l'application 10 min, puis la rouvrir | Session conservée ou reconnexion propre |
| 27 | Android d'entrée de gamme : ouvrir le tableau de bord et la liste des véhicules | Moins de 5 s en 4G, sans blocage |
| 28 | Photo d'un reçu en 3G | Envoi réussi, éventuellement avec une attente affichée |

## Rapport
Envoyer :
- le modèle de téléphone ;
- la version d'Android ou d'iOS ;
- le réseau utilisé ;
- les numéros des lignes NON OK, avec les captures d'écran.

Le pilote n'accueille des données réelles qu'une fois les lignes 10 à 22 OK sur au moins deux téléphones, dont l'Android d'entrée de gamme.
