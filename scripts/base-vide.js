// Code de sortie 0 si la base est neuve (aucune table « users »), 1 sinon, 2 en cas d'erreur de connexion.
// Utilisé par scripts/demarrage.sh : l'initialisation ne se fait jamais sur une base qui contient déjà des données.
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
prisma.$queryRawUnsafe(`SELECT to_regclass('public.users') IS NULL AS vide`)
  .then((r) => { const vide = !!(r && r[0] && r[0].vide); console.log(vide ? 'Base neuve : initialisation.' : 'Base existante : pas d\'initialisation.'); process.exitCode = vide ? 0 : 1; })
  .catch((e) => { console.error('Connexion à la base impossible :', e.message); process.exitCode = 2; })
  .finally(() => prisma.$disconnect());
