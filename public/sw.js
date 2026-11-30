// SYLLOGISTIQUE — Service Worker
// Met en cache uniquement l'interface (HTML/manifest/icônes), pas les données de l'API.
// Les données restent toujours à jour car chaque appel /api reste en direct (network).

const CACHE_NAME = 'syllogistique-shell-v168';
const SHELL_FILES = [
  './index.html',
  './css/app.css',
  './core.js',
  './chauffeur.js',
  './appareils.js',
  './marque.js',
  './profils.js',
  './manifest.json',
  './icon-192.png',
  './logo-syl.png',
  './dg-camion.jpg',
  './logos/chauffeurs-sm.webp',
  './logos/logistique-sm.webp',
  './logos/operations-sm.webp',
  './logos/hse-sm.webp',
  './logos/stock-sm.webp',
  './logos/dg-sm.webp',
  './logos/atelier-sm.webp',
  './logos/comptabilite-sm.webp',

  './icon-512.png',
  './icon-180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Ne jamais intercepter les appels vers l'API (autre origine ou /api) : toujours en direct.
  if (url.origin !== self.location.origin) return;
  // L'API est servie sur la MÊME adresse que l'interface (/vehicles, /sales…) : seuls les fichiers
  // de l'interface (sous /app/, portée du service worker) sont mis en cache, jamais les données métier.
  if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  // Seules les lectures sont mises en cache (jamais les envois de données).
  if (event.request.method !== 'GET') return;

  // Interface (même origine) : RÉSEAU D'ABORD pour toujours afficher la dernière version ;
  // le cache ne sert qu'en secours hors connexion.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((r) => r || (event.request.mode === 'navigate' ? caches.match('./index.html') : undefined))),
  );
});
