# Protocole commun SYL-APP/1 — brancher une application au SYL MASTER ADMIN

Ce guide sert à brancher **toute** application SYL (RESTO GESTION, SYL MOBILE, applications futures) au Master,
sans créer un système administratif différent pour chaque application.

## Principes

- **Chaque application garde ses données.** Elle ne remonte que l'état de ses entreprises : identifiant, nom, ville,
  responsable, téléphone, statut, date de fin d'abonnement, nombre d'utilisateurs. Jamais les ventes, la caisse, le stock
  ou les clients de l'entreprise.
- **Chaque entreprise reste séparée.** L'identifiant d'une entreprise est celui de l'application ; le Master le range
  sous le code de l'application (une même valeur dans deux applications donne deux entreprises différentes).
- **Le Master décide en dernier.** Le propriétaire peut suspendre ou révoquer une entreprise dans le Master ;
  l'application applique cette décision. Le Master n'active jamais une entreprise sur la seule déclaration d'un client.
- **Aucune requête sans signature.** Une requête non signée, trop ancienne ou rejouée est refusée et notée.
- **Sans réglage, rien ne change.** Tant que `SYL_MASTER_URL` et `SYL_MASTER_CLE` ne sont pas définis dans l'application,
  elle fonctionne exactement comme avant.

## Ce qu'il faut dans l'application

| Secret | Valeur |
|---|---|
| `SYL_MASTER_URL` | adresse du Master, ex. `https://syllogistique-master.onrender.com` |
| `SYL_MASTER_APP` | code de l'application dans le Master, ex. `RESTO-GESTION` |
| `SYL_MASTER_CLE` | clé de connexion, affichée une fois dans Master › Applications › Clé de connexion |

La clé n'est jamais écrite dans le code, ni dans un fichier, ni envoyée par message. Le Master ne la stocke pas : il la
recalcule. « Changer la clé » dans le Master coupe immédiatement l'ancienne.

## Signature de chaque requête

Toutes les requêtes sont des `POST` JSON vers `SYL_MASTER_URL + chemin`, avec ces en-têtes :

| En-tête | Contenu |
|---|---|
| `x-syl-app` | code de l'application |
| `x-syl-time` | heure en millisecondes (accepté à ± 5 minutes) |
| `x-syl-nonce` | 16 à 64 caractères aléatoires `[A-Za-z0-9_-]`, jamais réutilisés |
| `x-syl-signature` | HMAC-SHA256 en hexadécimal, clé = `SYL_MASTER_CLE`, message = `temps + "." + nonce + "." + corps` |

Le corps signé est exactement le texte JSON envoyé.

```js
async function appelMaster(env, chemin, donnees) {
  const corps = JSON.stringify(donnees), temps = String(Date.now());
  const nonce = crypto.randomUUID().replace(/-/g, '');
  const cle = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SYL_MASTER_CLE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', cle, new TextEncoder().encode(`${temps}.${nonce}.${corps}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const r = await fetch(env.SYL_MASTER_URL.replace(/\/$/, '') + chemin, { method: 'POST', body: corps,
    headers: { 'content-type': 'application/json', 'x-syl-app': env.SYL_MASTER_APP, 'x-syl-time': temps, 'x-syl-nonce': nonce, 'x-syl-signature': hex } });
  return { status: r.status, corps: await r.json().catch(() => ({})) };
}
```

## Les trois appels

### 1. `POST /v1/app/sync` — synchronisation (conseillé : toutes les heures)

```json
{ "version": "2.0.0",
  "entreprises": [
    { "id": "8b1c…", "nom": "Restaurant Le Baobab", "ville": "Conakry", "responsable": "Aïssatou Bah",
      "telephone": "224620000000", "statut": "actif", "fin": "2027-01-31", "utilisateurs": 6, "categorie": "RESTAURANT" } ] }
```

- `statut` : `actif`, `essai`, `suspendu` ou `expire` (l'abonnement tenu par l'application).
- `fin` : date de fin d'abonnement (AAAA-MM-JJ ou millisecondes).
- `categorie` : code de catégorie du catalogue du Master, si elle est connue.

Réponse :

```json
{ "ok": true, "protocole": "SYL-APP/1", "recues": 1, "nouvelles": 0,
  "decisions": [ { "id": "8b1c…", "acces": false, "statut": "suspendu" } ], "heure": "…" }
```

`decisions` liste les entreprises que le propriétaire a **suspendues ou révoquées** dans le Master. L'application doit
bloquer leur travail (les données restent) et lever le blocage quand l'entreprise n'apparaît plus dans la liste.

Le premier appel signé réussi fait passer l'application de « en attente » à « connectée » dans le Master.
Une application branchée qui ne donne plus de nouvelles pendant 3 heures est signalée au propriétaire.

### 2. `POST /v1/app/licence` — décision du Master pour une entreprise (facultatif, en temps réel)

```json
{ "id": "8b1c…" }
```

Réponse : `{ "id": "8b1c…", "connue": true, "acces": true, "statut": "autorise" }` (ou `suspendu`, `revoque`).
Une entreprise encore inconnue du Master reçoit `acces: true` : la synchronisation suivante la déclarera.

### 3. `POST /v1/app/evenement` — signaler un événement au propriétaire

```json
{ "type": "ASSISTANCE", "entreprise": "8b1c…", "message": "La caisse ne s'ouvre plus." }
```

Types : `INSCRIPTION`, `PAIEMENT_DECLARE`, `ASSISTANCE`, `INCIDENT`, `ERREUR`, `INFO`. Chaque événement crée une
notification dans le Master (et sur le téléphone du propriétaire si ntfy ou l'e-mail est configuré). Limite :
120 événements par heure et par application. `PAIEMENT_DECLARE` signale un paiement **à vérifier** : il n'active rien.

## Codes de réponse

| Code | Sens |
|---|---|
| 200 | accepté |
| 400 | contenu incomplet ou illisible |
| 401 | signature absente, fausse, hors délai, ou application inconnue |
| 403 | application suspendue par le propriétaire |
| 409 | requête déjà reçue (même nonce) |
| 429 | trop de requêtes |
| 503 | le Master n'a pas sa clé maîtresse (`MASTER_LINK_SECRET`) |

En cas d'erreur réseau ou de 5xx, l'application continue de fonctionner normalement et réessaie au tour suivant.

## Ajouter une nouvelle application

1. Master › Applications › « Ajouter une application » (code, nom, catégorie du catalogue, adresse).
2. « Clé de connexion » : poser `SYL_MASTER_URL`, `SYL_MASTER_APP`, `SYL_MASTER_CLE` dans les secrets de l'application.
3. Dans l'application : un appel `sync` toutes les heures, et appliquer `decisions`.
4. Au premier appel réussi, l'application passe « connectée » dans le Master.
