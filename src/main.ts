import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { join } from 'path';
// Import compatible CommonJS / ESM (évite tout souci de typage selon la version de helmet)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const helmetModule = require('helmet');
const helmet = helmetModule.default ?? helmetModule;
import { AppModule } from './app.module';
import { LicenseService } from './license/license.service';

// Secrets JWT : sans eux, personne ne peut se connecter ; trop courts, ils se devinent. On refuse de démarrer sans, on avertit si trop courts.
function checkSecrets() {
  for (const k of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    const v = process.env[k];
    if (!v) throw new Error(`${k} est obligatoire (définissez-le dans les variables d'environnement).`);
    if (v.length < 32) console.warn(`⚠️  ${k} fait moins de 32 caractères : utilisez une valeur aléatoire plus longue.`);
  }
  if (process.env.JWT_ACCESS_SECRET === process.env.JWT_REFRESH_SECRET) console.warn('⚠️  JWT_ACCESS_SECRET et JWT_REFRESH_SECRET sont identiques : utilisez deux valeurs différentes.');
}

async function bootstrap() {
  checkSecrets();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Derrière le proxy de l'hébergeur (Render…) : nécessaire pour que la limite
  // de requêtes s'applique par visiteur et non pour tout le monde à la fois.
  app.set('trust proxy', 1);

  // En-têtes de sécurité HTTP. CORP « cross-origin » : le site Netlify doit pouvoir
  // afficher les images téléversées. Pas de CSP : l'API ne sert que du JSON et des fichiers.
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' }, contentSecurityPolicy: false }));

  // CORS : seuls les sites listés dans CORS_ORIGINS (séparés par des virgules) peuvent appeler l'API.
  const origins = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length) {
    app.enableCors({ origin: origins });
  } else if (process.env.NODE_ENV === 'production') {
    // En production, sans liste explicite, aucun autre site n'est autorisé : l'application (/app/) est
    // servie à la même adresse que l'API et n'a pas besoin de CORS.
    console.warn('ℹ️  CORS_ORIGINS non défini : appels depuis un autre site refusés (application servie sur /app/).');
  } else {
    console.warn('⚠️  CORS_ORIGINS non défini (hors production) : tous les sites sont autorisés.');
    app.enableCors();
  }
  // Licence : si MASTER_URL est défini, l'API reste fermée tant que l'installation n'est pas activée
  // ou si la licence est suspendue, révoquée, expirée ou non vérifiée depuis plus de 7 jours.
  const lic = app.get(LicenseService);
  app.use(async (req: any, res: any, next: any) => {
    if (!lic.enforced) return next();
    const p: string = req.path || '';
    if (['/app', '/site', '/uploads', '/license', '/docs', '/branding', '/health'].some((x) => p === x || p.startsWith(x + '/'))) return next();
    try {
      const s = await lic.state();
      if (s.state === 'UNACTIVATED' || s.state === 'BLOCKED') {
        return res.status(402).json({ statusCode: 402, code: 'LICENSE_' + s.state, reason: s.reason ?? null, message: s.message });
      }
    } catch { /* en cas de doute, ne pas bloquer à tort */ }
    next();
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  // Fichiers envoyés (photos, reçus, documents) : servis uniquement par UploadsController, avec un lien
  // signé et temporaire (src/uploads/file-links.ts). Plus de lecture libre du dossier du disque.

  // Application web SYLLOGISTIQUE (PWA) servie sur /app/ — même adresse que l'API, donc sans CORS.
  app.useStaticAssets(join(__dirname, '..', 'public'), { prefix: '/app/', index: 'index.html', dotfiles: 'deny' });

  // L'adresse racine mène à l'application (évite le « Cannot GET / » quand on ouvre le lien sans /app/).
  app.getHttpAdapter().get('/', (_req: any, res: any) => res.redirect('/app/'));

  // Site de vente SYLLOGISTIQUE (page d'accueil, paiement Orange Money, espace abonné) servi sur /site/.
  app.useStaticAssets(join(__dirname, '..', 'public', 'site'), { prefix: '/site/', index: 'index.html', dotfiles: 'deny' });

  // Documentation Swagger : désactivée en production (ENABLE_DOCS=true pour la réactiver).
  const docsEnabled = process.env.ENABLE_DOCS === 'true' || process.env.NODE_ENV !== 'production';
  if (docsEnabled) {
    const config = new DocumentBuilder()
      .setTitle('SYLLOGISTIQUE API')
      .setDescription(
        "API de gestion logistique, transport, flotte et stocks — Offline-First",
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
  }

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`🚀 SYLLOGISTIQUE API démarrée sur http://localhost:${port}`);
  if (docsEnabled) console.log(`📘 Documentation Swagger : http://localhost:${port}/docs`);
}
bootstrap();
