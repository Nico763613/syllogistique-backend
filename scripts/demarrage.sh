#!/bin/sh
# Démarrage du serveur (image Docker). Sur une base NEUVE seulement : création des tables
# (prisma db push, qui refuse toute perte de données) puis rôles et données de référence (seed).
# Sur une base existante, rien n'est modifié ici : les mises à niveau passent par les migrations numérotées
# exécutées au démarrage de l'application (src/migrations).
set -e
set +e; node scripts/base-vide.js; etat=$?; set -e
if [ "$etat" = "2" ]; then echo "Arrêt : base inaccessible."; exit 1; fi
if [ "$etat" = "0" ]; then
  npx prisma db push --skip-generate
  node -r ts-node/register/transpile-only prisma/seed.ts
fi
exec node dist/main
