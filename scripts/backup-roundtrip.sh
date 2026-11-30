#!/usr/bin/env bash
# Preuve de bout en bout de la chaîne de sauvegarde, sur une base de TEST uniquement :
#   copie (pg_dump) → chiffrement (CMS AES-256, clé publique) → effacement de la copie en clair
#   → déchiffrement (clé privée) → restauration dans une base NEUVE et isolée → comparaison table par table.
# Mêmes commandes que la sauvegarde quotidienne (dépôt syllogistique-sauvegardes-).
# La paire de clés est jetable : créée pour ce test, puis effacée. Ne jamais lancer sur une base client.
#
# Usage : SOURCE_URL=postgresql://… ADMIN_URL=postgresql://…/postgres [PGBIN=/usr/lib/postgresql/16/bin] bash scripts/backup-roundtrip.sh
# PGBIN : outils PostgreSQL de la MÊME version majeure que le serveur (une copie faite par pg_dump 18 contient des
# réglages inconnus d'un serveur 16 et sa restauration échoue).
set -euo pipefail
if [ -n "${PGBIN:-}" ]; then export PATH="$PGBIN:$PATH"; fi
echo "Outils : $(pg_dump --version) ; serveur : $(psql "$SOURCE_URL" -Atc 'show server_version')"
: "${SOURCE_URL:?SOURCE_URL manquant (base de test à sauvegarder)}"
: "${ADMIN_URL:?ADMIN_URL manquant (connexion qui peut créer une base)}"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
CIBLE="restauration_test_$(date +%s)"
CIBLE_URL="${ADMIN_URL%/*}/$CIBLE"

echo "== 1. Paire de clés jetable (test uniquement)"
openssl req -x509 -newkey rsa:3072 -nodes -days 1 -subj "/CN=Test sauvegarde SYL" \
  -keyout "$WORK/cle-privee.pem" -out "$WORK/cle-publique.pem" 2>/dev/null

echo "== 2. Copie de la base"
pg_dump --format=custom --no-owner --no-privileges --dbname "$SOURCE_URL" --file "$WORK/base.dump"
ls -l "$WORK/base.dump" | awk '{print "   taille copie en clair :", $5, "octets"}'

echo "== 3. Chiffrement, puis effacement de la copie en clair"
# Commande identique à la sauvegarde quotidienne (mode flux -stream, AES-256, DER)
openssl cms -encrypt -binary -stream -aes256 -in "$WORK/base.dump" -out "$WORK/base.dump.cms" -outform DER "$WORK/cle-publique.pem"
sha256sum "$WORK/base.dump" | awk '{print $1}' > "$WORK/empreinte-origine"
rm -f "$WORK/base.dump"
ls -l "$WORK/base.dump.cms" | awk '{print "   taille copie chiffrée :", $5, "octets"}'
if pg_restore --list "$WORK/base.dump.cms" >/dev/null 2>&1; then echo "ÉCHEC : la copie chiffrée est lisible sans clé"; exit 1; fi
echo "   la copie chiffrée est illisible sans la clé privée : OK"

echo "== 4. Déchiffrement avec la clé privée"
openssl cms -decrypt -binary -inform DER -in "$WORK/base.dump.cms" -inkey "$WORK/cle-privee.pem" -out "$WORK/base-dechiffree.dump"
if [ "$(sha256sum "$WORK/base-dechiffree.dump" | awk '{print $1}')" != "$(cat "$WORK/empreinte-origine")" ]; then
  echo "ÉCHEC : la copie déchiffrée diffère de l'originale"; exit 1; fi
echo "   empreinte SHA-256 identique à la copie d'origine : OK"

echo "== 5. Restauration dans une base neuve et isolée ($CIBLE)"
psql "$ADMIN_URL" -qc "CREATE DATABASE $CIBLE"
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$CIBLE_URL" "$WORK/base-dechiffree.dump"

echo "== 6. Comparaison table par table (nombre de lignes et empreinte du contenu)"
COUNT_SQL="DO \$\$ DECLARE r record; n bigint; h text; BEGIN CREATE TEMP TABLE _c(t text, n bigint, h text);
FOR r IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname NOT LIKE 'pg\\_%' AND schemaname <> 'information_schema' LOOP
EXECUTE format('SELECT count(*), coalesce(md5(string_agg(x::text, chr(10) ORDER BY x::text)), %L) FROM %I.%I x', 'vide', r.schemaname, r.tablename) INTO n, h; INSERT INTO _c VALUES (r.schemaname||'.'||r.tablename, n, h); END LOOP; END \$\$;
SELECT t || E'\t' || n || E'\t' || h FROM _c ORDER BY t;"
psql "$SOURCE_URL" -Atq -c "$COUNT_SQL" > "$WORK/avant.tsv"
psql "$CIBLE_URL" -Atq -c "$COUNT_SQL" > "$WORK/apres.tsv"
TABLES=$(wc -l < "$WORK/avant.tsv"); LIGNES=$(awk -F'\t' '{s+=$2} END {print s+0}' "$WORK/avant.tsv")
if diff -u "$WORK/avant.tsv" "$WORK/apres.tsv"; then
  echo "   $TABLES tables, $LIGNES lignes : nombre et contenu identiques avant et après restauration : OK"
else
  echo "ÉCHEC : différences entre la base d'origine et la base restaurée"; psql "$ADMIN_URL" -qc "DROP DATABASE $CIBLE"; exit 1
fi
echo "   tables non vides :"; awk -F'\t' '$2>0 {printf "     %s : %s\n", $1, $2}' "$WORK/avant.tsv" | head -40

echo "== 7. Nettoyage : base de restauration supprimée, clés et copies effacées"
psql "$ADMIN_URL" -qc "DROP DATABASE $CIBLE"
echo "RÉSULTAT : chaîne de sauvegarde vérifiée de bout en bout (création, chiffrement, déchiffrement, restauration, comparaison)."
