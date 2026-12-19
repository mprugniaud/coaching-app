/*
 * Service worker : l'app s'ouvre sans réseau (fichiers en cache) et la file
 * des séances part dès que le réseau revient, même l'app fermée
 * (Background Sync, Chrome Android).
 * ⚠ Changer VERSION à chaque modification d'un fichier de l'app, sinon le
 *   téléphone garde l'ancienne version en cache. Format flx-v1.X.Y (= tag
 *   GitHub vX.Y.Z du dépôt) : correctif → Y+1 ; nouvelle fonction → X+1, Y=0 ;
 *   gros changement → 2.0.0. (Avant le 2026-10-25 : ma-seance-v1…v20 = v1.0.0.)
 */
const VERSION = "flx-v1.23.0";
const FICHIERS = [
  "./", "index.html", "style.css", "app.js", "coach.js", "muscles.js", "db.js", "sync.js", "demo.js",
  "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon.svg", "favicon-32.png",
  "apple-touch-icon.png", "fonts/inter.woff2", "fonts/archivo.woff2"
];

importScripts("db.js", "sync.js");

self.addEventListener("install", function (e) {
  // cache: "reload" : sinon le navigateur peut resservir l'ANCIEN fichier gardé
  // dans son cache HTTP (GitHub Pages : 10 min), et la nouvelle version
  // s'installerait avec l'ancien contenu.
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(FICHIERS.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    // On ne garde que la version courante, et la copie de secours des données (db.js).
    caches.keys()
      .then((cles) => Promise.all(cles.filter((k) => k !== VERSION && k !== CACHE_SECOURS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Fichiers de l'app : cache d'abord. Les appels à Apps Script passent tels quels
// (le programme et les vidéos sont gardés dans IndexedDB par l'app).
self.addEventListener("fetch", function (e) {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(function (r) {
      if (r) return r;
      // Corps 3D de l'app de Félix (≈ 0,7 Mo) : pas téléchargé par les élèves à
      // l'installation, gardé au premier affichage pour marcher ensuite sans réseau.
      if (url.pathname.indexOf("/corps/") !== -1) {
        return fetch(e.request).then(function (rep) {
          if (rep.ok) { const copie = rep.clone(); caches.open(VERSION).then(function (c) { c.put(e.request, copie); }); }
          return rep;
        });
      }
      return fetch(e.request).catch(function () {
        return e.request.mode === "navigate" ? caches.match("index.html") : Response.error();
      });
    })
  );
});

// La page demande la version installée (affichée dans les Réglages).
self.addEventListener("message", function (e) {
  if (e.data === "version" && e.source) e.source.postMessage({ version: VERSION });
});

self.addEventListener("sync", function (e) {
  if (e.tag !== "envois") return;
  // Échouer tant qu'il reste des envois : Android reprogramme alors la synchro.
  e.waitUntil(envoyerFile().then(function (bilan) {
    // Page ouverte : elle relit la charge (sinon elle afficherait l'ancienne).
    if (bilan.envoyes) {
      self.clients.matchAll().then((cl) => cl.forEach((c) => c.postMessage({ envoyes: bilan.envoyes })));
    }
    return envoisTous();
  }).then(function (reste) {
    if (reste.some((x) => !x.refuse)) throw new Error("Envois en attente : nouvel essai plus tard");
  }));
});

/*
 * App de Félix (mode coach) : notifications envoyées par le VPS (Web Push, voir
 * tools/tache_vps.py). Message = {titre, corps, url, badge, tag}. Chaque
 * notification reçue doit être affichée (Safari et Chrome l'exigent).
 */
self.addEventListener("push", function (e) {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (err) { m = { corps: e.data ? e.data.text() : "" }; }
  const montrer = self.registration.showNotification(m.titre || "FLX Coach", {
    body: m.corps || "",
    tag: m.tag || undefined,
    icon: "icon-192.png",
    badge: "icon-192.png",
    data: { url: m.url || "./" }
  });
  // Chiffre sur l'icône : les cartes à traiter (iOS 16.4+, Chrome installé).
  const badge = typeof m.badge === "number" && self.navigator.setAppBadge
    ? self.navigator.setAppBadge(m.badge).catch(function () {}) : Promise.resolve();
  e.waitUntil(Promise.all([montrer, badge]));
});

/*
 * Abonnement renouvelé par le navigateur (v1.16.1) : le nouveau est redonné au
 * Pilotage sans attendre que l'app soit ouverte. Firefox et Safari (donc iPhone)
 * envoient cet événement ; Chrome non (vu le 2026-12-12 : abonnement tombé en
 * 410 sans prévenir), l'app le rattrape alors à sa prochaine ouverture.
 */
self.addEventListener("pushsubscriptionchange", function (e) {
  e.waitUntil(reabonnerDepuisSW(e.oldSubscription, e.newSubscription).catch(function () {}));
});

async function reabonnerDepuisSW(ancien, nouveau) {
  const config = await kvGet("config");
  if (!config || config.demo || !config.url || !config.cle) return;
  let sub = nouveau;
  if (!sub) {
    const cle = ancien && ancien.options && ancien.options.applicationServerKey;
    if (!cle) return;
    sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cle });
  }
  const ua = self.navigator.userAgent;
  const appareil = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : "Ordinateur";
  const corps = config.coach
    ? { action: "coach", coach: config.cle, op: "abonner", abonnement: sub.toJSON(), appareil: appareil }
    : { action: "notifsEleve", cle: config.cle, op: "abonner", abonnement: sub.toJSON(), appareil: appareil };
  await posterJSON(config.url, corps);   // sync.js (text/plain : pas de requête préalable CORS)
}

// Toucher la notification : l'app s'ouvre (ou revient au premier plan) sur la carte.
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./", self.registration.scope).href;
  const carte = new URLSearchParams(new URL(url).hash.slice(1)).get("carte");
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (fenetres) {
    const ouverte = fenetres.find(function (f) { return f.url.indexOf(self.registration.scope) === 0; });
    if (ouverte) {
      if (carte) ouverte.postMessage({ carte: carte });
      return ouverte.focus();
    }
    return self.clients.openWindow(url);
  }));
});
