/*
 * « FLX Training » en mode coach : l'app de Félix (v1.15.0).
 *
 * Même app, ouverte avec un lien coach « …/coaching-app/#coach=<code> » (menu
 * du Pilotage « Lien de l'app coach (QR code)… »). Trois onglets :
 *   Élèves     : un élève par ligne, statut de la semaine, une pastille par séance ;
 *   À traiter  : les cartes (alerte, vidéo d'un élève, séance finie, semaine à programmer, à relancer),
 *                chacune avec le bouton qui la règle (WhatsApp, ouvrir le classeur…) ;
 *   Réglages   : quelles cartes sonnent, règles, notifications de ce téléphone.
 * Les cartes sont faites par le Pilotage (passageCoach_, toutes les 5 min par le
 * VPS) ; les notifications partent du VPS (Web Push), reçues par sw.js.
 *
 * Chargé AVANT app.js : ce fichier ne fait que définir des fonctions, appelées
 * par app.js (demarrer → coachDemarrer, rendre → VUES_COACH). Elles utilisent
 * les outils d'app.js (etat, esc, ic, toast, naviguer…), présents à l'appel.
 * Les fonctions « pures » (messages WhatsApp, dates relatives, tri) sont testées
 * par tests/test_app.js.
 */
"use strict";

/** Ordre des cartes : le plus urgent en haut. */
const COACH_ORDRE = { alerte: 0, video: 1, finie: 2, programmer: 3, relancer: 4 };
const COACH_TYPES = {
  alerte: { libelle: "Alerte", icone: "alerte", cls: "c-alerte" },
  video: { libelle: "Vidéo à regarder", icone: "camera", cls: "c-video" },
  finie: { libelle: "Séance finie", icone: "check", cls: "c-finie" },
  programmer: { libelle: "Semaine à programmer", icone: "calendrier", cls: "c-programmer" },
  relancer: { libelle: "À relancer", icone: "horloge", cls: "c-relancer" }
};
const COACH_STATUTS = {
  "Semaine terminée": "s-ok", "En cours": "s-encours", "Pas commencée": "s-rien", "À programmer": "s-programmer", "Erreur": "s-rien"
};
const JOURS_SEMAINE = ["", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

const VUES_COACH = {
  coachEleves: () => vueCoachEleves(),
  coachTraiter: () => vueCoachTraiter(),
  coachCarte: () => vueCoachCarte(),
  coachFiche: () => vueCoachFiche(),
  coachReglages: () => vueCoachReglages()
};


/* ============================== DÉMARRAGE =============================== */

async function coachDemarrer() {
  Object.assign(ICONES, {
    alerte: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    horloge: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    eleves: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    liste: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
    message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    cloche: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>'
  });
  Object.assign(actions, ACTIONS_COACH);
  etat.coach = (await kvGet("coach")) || null;
  etat.coachCarte = null;      // id de la carte ouverte
  etat.coachEleve = null;      // id du classeur de l'élève ouvert
  etat.coachMessage = {};      // id de carte → message WhatsApp modifié
  etat.coachVideos = {};       // id du fichier Drive → {url} (prête) ou {progres, erreur} (en chargement)
  etat.vue = "coachEleves";

  // Ouverte depuis une notification : « #carte=<id> » (sw.js, notificationclick).
  const carte = new URLSearchParams(location.hash.slice(1)).get("carte");
  if (carte) { history.replaceState(null, "", location.pathname); etat.coachCarte = carte; etat.vue = "coachTraiter"; }
  history.replaceState({ vue: etat.vue }, "");
  rendre();

  if (etat.bienvenue) toast("Bienvenue dans l'app coach ! Chargement des élèves…", 4000);
  await coachCharger();
  if (carte) coachOuvrirCarte(carte, true);
  coachReabonner();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") coachCharger().then(() => coachReabonner(true));
  });
  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data && e.data.carte) { coachCharger().then(() => coachOuvrirCarte(e.data.carte, false)); }
    });
  }
}


/** Relit élèves et cartes. Sans réseau, on garde ce qu'on a. */
async function coachCharger() {
  const c = etat.config;
  if (!navigator.onLine) { etat.enLigne = false; rendre(); return; }
  etat.coachChargement = true;
  try {
    const r = await fetch(c.url + "?api=coach&coach=" + encodeURIComponent(c.cle), { redirect: "follow" });
    const d = await r.json();
    if (!d.ok) { toast(d.erreur || "Réponse inattendue du serveur", 6000); return; }
    d.recu = Date.now();
    etat.coach = d;
    await kvSet("coach", d);
    coachBadge();
  } catch (err) {
    toast("Serveur injoignable : " + err.message, 4000);
  } finally {
    etat.coachChargement = false;
    // Félix regarde une vidéo : un redessin la couperait.
    const v = document.querySelector("video.coach-video");
    if (etat.config && etat.config.coach && !(v && !v.paused)) rendre();
  }
}


/** Chiffre sur l'icône de l'app : les cartes à traiter. */
function coachBadge() {
  const n = coachCartes().length;
  try {
    if (n && navigator.setAppBadge) navigator.setAppBadge(n);
    else if (!n && navigator.clearAppBadge) navigator.clearAppBadge();
  } catch (err) {}
}


async function coachPost(op, donnees) {
  const c = etat.config;
  return posterJSON(c.url, Object.assign({ action: "coach", coach: c.cle, op: op }, donnees || {}));
}


/* ============================== OUTILS PURS ============================= */

/** « aujourd'hui », « hier », « il y a 9 j » ; « — » sans date. */
function depuisQuand(ms, maintenant) {
  if (!ms) return "—";
  const jour = (t) => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  const j = Math.round((jour(maintenant) - jour(ms)) / 864e5);
  return j <= 0 ? "aujourd'hui" : j === 1 ? "hier" : "il y a " + j + " j";
}


/** Cartes triées : type (alerte d'abord), puis la plus récente. */
function trierCartes(cartes) {
  return cartes.slice().sort((a, b) =>
    (COACH_ORDRE[a.type] ?? 9) - (COACH_ORDRE[b.type] ?? 9) || (b.cree || 0) - (a.cree || 0));
}


/**
 * Élèves triés : ceux qui ont une carte (alerte d'abord), puis les semaines pas
 * commencées, à programmer, en cours, terminées.
 */
function trierEleves(eleves, cartes) {
  const rang = (e) => {
    const t = cartes.filter((c) => c.detail && c.detail.classeur === e.id).map((c) => COACH_ORDRE[c.type] ?? 9);
    return t.length ? Math.min(...t) : 10;
  };
  const statut = { "Erreur": 0, "Pas commencée": 1, "À programmer": 2, "En cours": 3, "Semaine terminée": 4 };
  return eleves.slice().sort((a, b) => rang(a) - rang(b) || (statut[a.statut] ?? 5) - (statut[b.statut] ?? 5) ||
    String(a.nom).localeCompare(String(b.nom), "fr"));
}


/**
 * Message WhatsApp proposé pour une carte : un modèle à trous, que Félix relit
 * et modifie avant d'envoyer. null : pas de message pour ce type.
 */
function messageWhatsApp(carte, prenom) {
  const d = carte.detail || {};
  const p = prenom || "";
  const seance = (t) => String(t || "").replace(/^Séance/, "séance");
  if (carte.type === "finie") {
    const rpe = d.rpe ? " RPE moyen " + String(d.rpe).replace(".", ",") + "," : "";
    const dur = (d.exos || []).filter((x) => x.rpe).sort((a, b) => b.rpe - a.rpe)[0];
    const pointe = dur && dur.rpe >= 8 ? " " + dur.nom + " à RPE " + dur.rpe + ", c'était costaud." : "";
    return "Bravo " + p + " pour ta " + (seance(d.seance) || "séance") + " !" + (rpe ? rpe.replace(/,$/, ".") : "") + pointe +
      " Comment tu l'as sentie ?";
  }
  if (carte.type === "video") {
    // Félix complète avec sa correction : on ne pose que le début.
    return "Salut " + p + ", j'ai regardé ta vidéo" + (d.exo ? " de " + d.exo : "") + " ! " +
      (d.question ? "Pour ta question : " : "");
  }
  if (carte.type === "alerte" && d.motif === "douleur") {
    const texte = String(d.commentaire || "").replace(/^📱\s*/, "").slice(0, 80);
    return "Salut " + p + ", j'ai vu ton commentaire sur " + (d.exo || "la séance") + (texte ? " (« " + texte + " »)" : "") +
      ". Ça va ? Dis-moi où tu as mal exactement, on adapte la suite.";
  }
  if (carte.type === "alerte" && d.motif === "muscles") {
    const noms = (d.muscles || []).map((m) => String((typeof NOMS_MUSCLES !== "undefined" && NOMS_MUSCLES[m.muscle]) || m.muscle).toLowerCase());
    const liste = noms.length > 1 ? noms.slice(0, -1).join(", ") + " et " + noms[noms.length - 1] : noms[0] || "certains muscles";
    return "Salut " + p + ", avant ta " + (seance(d.seance) || "prochaine séance") + " : tes " + liste +
      " ont encore pas mal travaillé ces derniers jours. Comment tu les sens ? Si c'est lourd, on allège ou on décale.";
  }
  if (carte.type === "alerte") {
    return "Salut " + p + ", ta charge a bien monté la semaine dernière. Comment tu te sens ? Si tu es fatigué(e), on allège la prochaine séance.";
  }
  if (carte.type === "relancer") {
    return "Salut " + p + " ! Ça fait " + (d.jours || "quelques") + " jours, tout va bien ? " +
      (d.seance ? "Ta " + seance(d.seance) + " t'attend dans l'app." : "Ta semaine t'attend dans l'app.");
  }
  return null;
}


/** Lien WhatsApp avec le message prêt ; "" sans numéro. */
function lienWhatsApp(tel, message) {
  return tel ? "https://wa.me/" + tel + "?text=" + encodeURIComponent(message || "") : "";
}


/** Clé publique VAPID (base64url) → octets, pour pushManager.subscribe. */
function octetsCle(b64) {
  const s = (b64 + "===".slice((b64.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}


/* ============================== DONNÉES ================================= */

function coachCartes() {
  const d = etat.coach;
  return d ? trierCartes(d.cartes || []) : [];
}

function coachEleve(id) {
  return ((etat.coach && etat.coach.eleves) || []).find((e) => e.id === id) || null;
}

const prenomDe = (nom) => String(nom || "").split(" ")[0];


/* ================================ ÉCRANS ================================ */

function ongletsCoach(actif) {
  const n = coachCartes().length;
  const b = (id, vue, icone, libelle, badge) => `<button class="${actif === id ? "on" : ""}" data-a="coach-onglet" data-vue="${vue}">
    ${ic(icone)}<span>${libelle}</span>${badge ? `<b class="pastille">${badge}</b>` : ""}</button>`;
  return `<nav class="onglets trois">${b("eleves", "coachEleves", "eleves", "Élèves")}${b("traiter", "coachTraiter", "liste", "À traiter", n)}${b("reglages", "coachReglages", "reglages", "Réglages")}</nav>`;
}

function enTeteCoach(titre, sousTitre) {
  const jour = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "short" });
  const etatReseau = !etat.enLigne ? `<span class="badge">${ic("horsligne", "sm")}Hors réseau</span>`
    : etat.coachChargement ? `<span class="badge">Mise à jour…</span>` : "";
  return `<div class="top"><div><p class="muted sm">${esc(jour.charAt(0).toUpperCase() + jour.slice(1))}</p>
      <h1>${esc(titre)}</h1>${sousTitre ? `<p class="sm muted">${sousTitre}</p>` : ""}</div>
    <div class="row">${etatReseau}<button class="btn icon" data-a="coach-actualiser" aria-label="Actualiser">${ic("rafraichir")}</button></div></div>`;
}

/** Bandeau d'installation (iPhone) ou d'activation des notifications, en haut des écrans. */
function bandeauNotifications() {
  if (estIOS() && !estInstallee()) {
    return `<div class="card focus stack" style="margin-bottom:12px"><h3>Installe l'app pour les notifications</h3>
      <p class="sm">Sur iPhone, les notifications ne marchent que depuis l'icône de l'écran d'accueil.</p>
      <p class="sm">1. Touche <b>Partager</b> (le carré avec une flèche).<br>2. <b>Sur l'écran d'accueil</b>, puis <b>Ajouter</b>.<br>3. Ouvre l'app depuis l'icône, puis active les notifications.</p></div>`;
  }
  if (!("Notification" in window) || !("PushManager" in window)) return "";
  if (Notification.permission === "granted" && etat.coach && etat.coach.abonnements) return "";
  if (Notification.permission === "denied") {
    return `<div class="card warn stack" style="margin-bottom:12px"><h3>Notifications bloquées</h3>
      <p class="sm muted">Réactive-les dans les réglages du téléphone (Notifications → FLX Training).</p></div>`;
  }
  return `<div class="card focus row" style="margin-bottom:12px"><div class="tile">${ic("cloche")}</div>
    <div class="grow"><h3>Notifications</h3><p class="xs muted">Pour savoir quand un élève finit une séance.</p></div>
    <button class="btn sm hero-btn" data-a="coach-notifs">Activer</button></div>`;
}

function pastillesSeances(seances) {
  return `<span class="pastilles">${(seances || []).map((s) =>
    `<span class="p-${s.statut === "faite" ? "faite" : s.statut === "en_cours" ? "encours" : "afaire"}" title="${esc(s.titre)}"></span>`).join("")}</span>`;
}

function vueCoachEleves() {
  const d = etat.coach;
  if (!d) return enTeteCoach("Élèves") + `<div class="card vide-etat">Chargement…</div>` + ongletsCoach("eleves");
  const eleves = trierEleves(d.eleves || [], d.cartes || []);
  const faites = eleves.reduce((n, e) => n + (e.faites || 0), 0), total = eleves.reduce((n, e) => n + (e.total || 0), 0);
  let h = enTeteCoach("Élèves", `${faites} séance${faites > 1 ? "s" : ""} faite${faites > 1 ? "s" : ""} sur ${total} cette semaine`);
  h += bandeauNotifications();
  h += `<div class="liste">` + eleves.map((e) => {
    const alerte = (d.cartes || []).some((c) => c.type === "alerte" && c.detail && c.detail.classeur === e.id);
    return `<div class="item click" data-a="coach-eleve" data-id="${esc(e.id)}">
      <div class="avatar">${esc(String(e.nom).charAt(0).toUpperCase())}</div>
      <div class="grow"><div class="row"><p style="font-weight:600">${esc(e.nom)}</p>${alerte ? `<span class="badge danger">Alerte</span>` : ""}</div>
        <p class="xs muted"><span class="${COACH_STATUTS[e.statut] || ""}">${esc(e.statut || "pas encore lu")}</span> · ${esc(depuisQuand(e.derniere, Date.now()))}</p></div>
      ${pastillesSeances(e.seances)}${ic("droite", "sm")}</div>`;
  }).join("") + `</div>
    <div class="legende xs muted"><span><i class="p-faite"></i>faite</span><span><i class="p-encours"></i>en cours</span><span><i class="p-afaire"></i>à faire</span></div>`;
  if (d.maj) h += `<p class="xs subtle mt">Mis à jour à ${new Date(d.maj).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}. Les feuilles sont relues toutes les 5 minutes.</p>`;
  return h + ongletsCoach("eleves");
}

function boutonsCarte(c) {
  const e = coachEleve(c.detail && c.detail.classeur);
  const msg = messageWhatsApp(c, prenomDe(c.eleve));
  const wa = (libelle) => e && e.tel && msg
    ? `<button class="btn sm wa grow" data-a="coach-whatsapp" data-id="${esc(c.id)}">${ic("message", "sm")}${libelle}</button>` : "";
  const ok = `<button class="btn sm outline icone-seule" data-a="coach-traiter" data-id="${esc(c.id)}" aria-label="Marquer comme traité">${ic("check", "sm")}</button>`;
  const versMuscles = c.detail && c.detail.motif === "muscles" ? ` data-onglet="muscles"` : "";   // alerte muscles : la fiche s'ouvre sur ses muscles
  const fiche = e && etat.vue !== "coachFiche" ? `<button class="btn sm outline" data-a="coach-eleve" data-id="${esc(e.id)}"${versMuscles}>Sa fiche</button>` : "";
  if (c.type === "finie") return `<button class="btn sm grow" data-a="coach-carte" data-id="${esc(c.id)}">Voir et féliciter</button>${ok}`;
  if (c.type === "video") return `<button class="btn sm grow" data-a="coach-carte" data-id="${esc(c.id)}">${ic("lecture", "sm")}Regarder et répondre</button>${ok}`;
  // Sans numéro, le bouton principal devient « Sa fiche ».
  const ficheSeule = fiche.replace("btn sm outline", "btn sm grow");
  // Déjà sur sa fiche et sans numéro : rien d'autre que « traité ».
  if (c.type === "alerte") return (e && e.tel ? wa("Lui écrire") + fiche : ficheSeule) + ok;
  // La programmation reste dans les feuilles : on ouvre le classeur de l'élève.
  if (c.type === "programmer") return (e && e.url ? `<button class="btn sm grow" data-a="coach-classeur" data-id="${esc(e.id)}">Ouvrir son classeur</button>` : "") +
    `<button class="btn sm outline" data-a="coach-reporter" data-id="${esc(c.id)}">Demain</button>${ok}`;
  if (c.type === "relancer") return (e && e.tel ? wa("Relancer") : ficheSeule) +
    `<button class="btn sm outline" data-a="coach-reporter" data-id="${esc(c.id)}">Demain</button>${ok}`;
  return ok;
}

function carteCoach(c) {
  const t = COACH_TYPES[c.type] || { libelle: c.type, icone: "aide", cls: "" };
  const quand = c.type === "finie" || c.type === "video" ? " · " + depuisQuand(c.cree, Date.now()) : "";
  return `<div class="card carte-coach ${t.cls}"><div class="row" style="align-items:flex-start">
      <div class="tile">${ic(t.icone)}</div>
      <div class="grow"><p class="genre">${esc(t.libelle)}${esc(quand)}</p><h3>${esc(c.titre)}</h3>
        <p class="sm muted">${esc(c.resume)}</p></div></div>
    <div class="row actions-carte">${boutonsCarte(c)}</div></div>`;
}

function vueCoachTraiter() {
  const cartes = coachCartes();
  let h = enTeteCoach("À traiter", cartes.length ? `${cartes.length} chose${cartes.length > 1 ? "s" : ""} à faire, la plus urgente en haut` : "");
  h += bandeauNotifications();
  if (!etat.coach) h += `<div class="card vide-etat">Chargement…</div>`;
  else if (!cartes.length) {
    h += `<div class="vide-etat stack"><div class="tile ok" style="margin:0 auto">${ic("check")}</div>
      <h2 style="margin:8px 0 0">Tout est traité</h2><p class="sm">Une notification arrivera s'il se passe quelque chose.</p></div>`;
  } else h += cartes.map(carteCoach).join("");
  return h + ongletsCoach("traiter");
}

/** Détail d'une carte « séance finie » : chaque exo, puis le message à envoyer. */
function vueCoachCarte() {
  const c = coachCartes().find((x) => x.id === etat.coachCarte);
  if (!c) return `<button class="back" data-a="retour">${ic("gauche", "sm")}À traiter</button>
    <div class="card vide-etat">Cette carte a déjà été traitée.</div>`;
  if (c.type === "video") return vueCoachVideo(c);
  const d = c.detail || {}, e = coachEleve(d.classeur);
  let h = `<button class="back" data-a="retour">${ic("gauche", "sm")}À traiter</button>
    <div class="top"><div><h1>${esc(c.eleve)} · ${esc(d.seance || "")}</h1>
      <p class="sm muted">${esc(d.onglet || "")} · ${d.source === "app" ? "faite dans l'app" : "notée dans la feuille"}, ${esc(depuisQuand(c.cree, Date.now()))}</p></div></div>
    <div class="stats"><div><b>${d.duree ? d.duree + " min" : "—"}</b><span>durée</span></div>
      <div><b class="${d.rpe ? "txt-" + classeRPE(d.rpe) : ""}">${d.rpe ? fmtNum(d.rpe) : "—"}</b><span>RPE moyen</span></div>
      <div><b>${d.duree && d.rpe ? Math.round(d.duree * d.rpe) : (d.exos || []).length}</b><span>${d.duree && d.rpe ? "charge" : "exos"}</span></div></div>`;
  h += `<div class="liste">` + (d.exos || []).map((x) => `<div class="item"><div class="grow">
      <p style="font-weight:600">${esc(x.nom)}</p>
      ${x.fait ? `<p class="xs muted">${esc(x.fait)}</p>` : ""}
      ${x.commentaire ? `<p class="xs accent-txt">${esc(String(x.commentaire).replace(/^📱\s*/, ""))}</p>` : ""}</div>
      ${x.rpe ? `<span class="badge ${classeRPE(x.rpe)}">RPE ${esc(fmtNum(x.rpe))}</span>` : `<span class="xs subtle">—</span>`}</div>`).join("") + `</div>`;
  return h + blocReponse(c, e);
}

/** Message à envoyer à l'élève, modifiable, + WhatsApp et « Traité » (détail d'une carte). */
function blocReponse(c, e) {
  const msg = etat.coachMessage[c.id] ?? messageWhatsApp(c, prenomDe(c.eleve)) ?? "";
  return `<div class="card stack mt"><label class="genre" for="message-wa">Message proposé, modifiable</label>
    <textarea id="message-wa" data-in="coach-message" data-id="${esc(c.id)}" rows="4">${esc(msg)}</textarea>
    <div class="row">${e && e.tel ? `<button class="btn wa grow" data-a="coach-whatsapp" data-id="${esc(c.id)}">${ic("message", "sm")}Ouvrir dans WhatsApp</button>`
      : `<p class="xs muted grow">Pas de numéro pour ${esc(c.eleve)} : ajoute-le dans le Registre du Pilotage (colonne I, Téléphone).</p>`}
      <button class="btn outline" data-a="coach-traiter" data-id="${esc(c.id)}" data-retour="1">Traité</button></div></div>`;
}

/**
 * Vidéo envoyée par un élève : lue dans l'app (2026-12-19, avant : ouverte dans
 * Drive, il fallait être connecté au bon compte Google). Téléchargée par le
 * Pilotage avec le code coach, par morceaux, puis gardée sur le téléphone
 * (kv « videocoach-<id> », les COACH_VIDEOS_GARDEES dernières). Drive reste en secours.
 */
function vueCoachVideo(c) {
  const d = c.detail || {}, e = coachEleve(d.classeur);
  const duree = d.duree ? (d.duree >= 60 ? Math.floor(d.duree / 60) + " min " + (d.duree % 60 ? d.duree % 60 + " s" : "") : d.duree + " s") : "";
  let h = `<button class="back" data-a="retour">${ic("gauche", "sm")}À traiter</button>
    <div class="top"><div><h1>${esc(c.eleve)} · ${esc(d.exo || "Vidéo")}</h1>
      <p class="sm muted">${esc([d.seance, d.onglet].filter(Boolean).join(" · "))}${d.seance || d.onglet ? ", " : ""}envoyée ${esc(depuisQuand(c.cree, Date.now()))}${duree ? " · " + esc(duree.trim()) : ""}</p></div></div>`;
  if (d.question) h += `<div class="card stack"><p class="genre">Sa question</p><p>${esc(d.question)}</p></div>`;
  const v = d.fichier ? etat.coachVideos[d.fichier] : null;
  if (d.fichier && !v) coachVideoDuTelephone(d.fichier);
  if (v && v.url) {
    h += `<video class="coach-video apercu-video mt" src="${esc(v.url)}" controls playsinline preload="metadata"></video>`;
  } else if (v && v.progres !== undefined && !v.erreur) {
    h += `<button class="btn block hero-btn mt" disabled>${ic("lecture")}<span id="coach-video-prog">${coachTexteProgres(v.progres)}</span></button>`;
  } else {
    h += `<button class="btn block hero-btn mt" data-a="coach-video" data-id="${esc(c.id)}">${ic("lecture")}Regarder la vidéo</button>`;
    if (v && v.erreur) h += `<p class="xs" style="margin:6px 4px 0;color:var(--danger,#c0392b)">${esc(v.erreur)}</p>`;
  }
  h += `<p class="xs muted" style="margin:6px 4px 0">${d.lien ? `<a href="${esc(d.lien)}" target="_blank" rel="noopener">Ouvrir dans Google Drive</a>. ` : ""}
      ${d.cellule ? `Lien aussi dans sa feuille, à côté de l'exo (${esc(d.cellule.split("!").pop())}, « 🎥 Vidéo »).`
        : d.sansFeuille ? `Pas de lien dans sa feuille (${esc(d.sansFeuille)}).` : ""}</p>`;
  return h + blocReponse(c, e);
}

const FICHE_ONGLETS = [["charge", "Charge"], ["seances", "Séances"], ["muscles", "Muscles"]];

function vueCoachFiche() {
  const e = coachEleve(etat.coachEleve);
  if (!e) return `<button class="back" data-a="retour">${ic("gauche", "sm")}Élèves</button><div class="card vide-etat">Élève introuvable.</div>`;
  const d = etat.coach;
  const cartes = coachCartes().filter((c) => c.detail && c.detail.classeur === e.id);
  let h = `<button class="back" data-a="retour">${ic("gauche", "sm")}Retour</button>
    <div class="top"><div><h1>${esc(e.nom)}</h1>
      <p class="sm muted">${esc(e.onglet || "")}${e.onglet ? " · " : ""}<span class="${COACH_STATUTS[e.statut] || ""}">${esc(e.statut || "")}</span>${e.total ? ", " + e.faites + " séance" + (e.faites > 1 ? "s" : "") + " sur " + e.total : ""}</p></div></div>`;
  h += cartes.map(carteCoach).join("");
  // Trois onglets (demandé par Melchior le 2026-12-19) : la fiche devenait trop longue avec les muscles.
  // L'onglet choisi reste d'un élève à l'autre (comparer la charge de deux élèves sans re-choisir).
  const onglet = FICHE_ONGLETS.some(([k]) => k === etat.ficheOnglet) ? etat.ficheOnglet : "charge";
  h += `<div class="fiche-onglets" role="tablist">` + FICHE_ONGLETS.map(([k, l]) =>
    `<button role="tab" aria-selected="${onglet === k}" class="${onglet === k ? "on" : ""}" data-a="fiche-onglet" data-k="${k}">${l}</button>`).join("") + `</div>`;
  if (onglet === "muscles") h += blocMuscles(e) || `<div class="card mt"><p class="sm muted">Pas de données de muscles.</p></div>`;   // muscles.js
  if (onglet === "charge" && !(e.charges && e.charges.length)) h += `<div class="card mt"><p class="sm muted">Pas de suivi de charge pour cet élève.</p></div>`;
  if (onglet === "seances" && !(e.seances || []).length) h += `<div class="card mt"><p class="sm muted">Aucune séance dans sa semaine en tête.</p></div>`;
  if (onglet === "charge" && e.charges && e.charges.length) {
    const ici = new Date();
    const semaines = e.charges.map((v, i) => {
      const l = new Date(ici.getFullYear(), ici.getMonth(), ici.getDate() - 7 * i, 12);
      return { charge: v, lundi: lundiIso(l) };
    });
    const zone = e.acwr === null ? "" : e.acwr > d.seuils.danger ? "zone-pic" : e.acwr > d.seuils.haut ? "zone-vigilance" : e.acwr < d.seuils.bas ? "zone-bas" : "zone-ok";
    h += `<div class="card stack mt"><div class="row between"><h3>Charge par semaine</h3>
        ${e.acwr !== null ? `<span class="badge ${zone}"><span class="dot"></span>ACWR ${esc(fmtNum(e.acwr))}</span>` : ""}</div>
      ${graphiqueCharge(semaines, e.chronique)}
      <p class="xs subtle">Durée × RPE. Pointillés : moyenne des 4 semaines avant la semaine dernière.</p></div>`;
  }
  if (onglet === "seances" && (e.seances || []).length) {
    h += `<h2>${esc(e.onglet || "Cette semaine")}</h2><div class="liste">` + e.seances.map((s) => `<div class="item">
      ${pastillesSeances([s])}<div class="grow"><p style="font-weight:600">${esc(s.titre)}</p>
      <p class="xs muted">${s.statut === "faite" ? "faite" : s.statut === "en_cours" ? "en cours, " + s.remplis + "/" + s.attendu + " RPE" : "à faire"}</p></div>
      ${s.rpe ? `<span class="badge ${classeRPE(s.rpe)}">RPE ${esc(fmtNum(s.rpe))}</span>` : ""}</div>`).join("") + `</div>`;
  }
  const msg = "Salut " + prenomDe(e.nom) + " !";
  h += `<div class="stack mt">
    ${e.tel ? `<a class="btn block wa" href="${esc(lienWhatsApp(e.tel, msg))}" target="_blank" rel="noopener">${ic("message", "sm")}Lui écrire sur WhatsApp</a>`
      : `<p class="xs muted">Pas de numéro : ajoute-le dans le Registre du Pilotage (colonne I, Téléphone) pour les boutons WhatsApp.</p>`}
    ${e.url ? `<button class="btn outline block" data-a="coach-classeur" data-id="${esc(e.id)}">Ouvrir son classeur</button>` : ""}</div>`;
  return h;
}

function interrupteur(nom, actif, libelle, aide) {
  return `<button class="item interrupteur" data-a="coach-notif" data-k="${nom}" role="switch" aria-checked="${actif}">
    <span class="grow"><span style="font-weight:600;display:block">${libelle}</span><span class="xs muted">${aide}</span></span>
    <span class="bascule ${actif ? "on" : ""}"></span></button>`;
}

function vueCoachReglages() {
  const d = etat.coach;
  let h = enTeteCoach("Réglages");
  if (!d) return h + `<div class="card vide-etat">Chargement…</div>` + ongletsCoach("reglages");
  const n = d.notif, r = d.regles;
  h += `<h2>Me notifier pour</h2><div class="liste">
    ${interrupteur("finie", n.finie, "Séances finies", "Dès qu'un élève termine, dans l'app ou sur la feuille")}
    ${interrupteur("video", n.video !== false, "Vidéos des élèves", "Un élève t'envoie son geste à corriger")}
    ${interrupteur("alerte", n.alerte, "Alertes", "Charge en forte hausse, « douleur » en commentaire")}
    ${interrupteur("programmer", n.programmer, "Semaines à programmer", "Rien de prévu pour la semaine suivante")}
    ${interrupteur("relancer", n.relancer, "Élèves à relancer", "Aucune séance depuis plusieurs jours")}</div>
    <p class="xs muted" style="margin:8px 4px 0">Désactivé = la carte arrive quand même dans « À traiter », sans sonner.</p>`;
  const jours = [1, 2, 3, 4, 5, 6, 7].map((j) => `<option value="${j}" ${r.jourProgrammer === j ? "selected" : ""}>${JOURS_SEMAINE[j]}</option>`).join("");
  const heures = (k) => Array.from({ length: 24 }, (_, i) => `<option value="${i}" ${r[k] === i ? "selected" : ""}>${i} h</option>`).join("");
  h += `<h2>Règles</h2><div class="liste">
    <div class="item"><span class="grow">Relancer après</span>
      <button class="btn icon" data-a="coach-relance" data-v="-1" aria-label="Un jour de moins">${ic("moins")}</button>
      <b class="tnum" style="min-width:64px;text-align:center">${r.relanceJours} jours</b>
      <button class="btn icon" data-a="coach-relance" data-v="1" aria-label="Un jour de plus">${ic("plus")}</button></div>
    <div class="item"><label class="grow" for="jour-prog">Semaine à programmer dès le</label>
      <select id="jour-prog" class="champ court" data-in="coach-regle" data-k="jourProgrammer">${jours}</select></div>
    <div class="item"><span class="grow">Pas de notification de</span>
      <select class="champ court" data-in="coach-regle" data-k="silenceDe" aria-label="Début des heures calmes">${heures("silenceDe")}</select>
      <span>à</span><select class="champ court" data-in="coach-regle" data-k="silenceA" aria-label="Fin des heures calmes">${heures("silenceA")}</select></div></div>
    <p class="xs muted" style="margin:8px 4px 0">Règles communes à tous les coachs.</p>`;
  const perm = "Notification" in window ? Notification.permission : "indisponible";
  // Permission donnée mais plus d'abonnement côté serveur : le navigateur l'a renouvelé, coachReabonner le refait.
  const retablir = perm === "granted" && !d.abonnements;
  if (retablir) coachReabonner();
  const etatNotif = perm === "granted" && d.abonnements ? `<b class="txt-rpe-facile">activées</b>`
    : retablir ? `<b>rétablissement…</b>`
    : perm === "denied" ? `<b class="txt-rpe-max">bloquées</b>` : `<b>désactivées</b>`;
  h += `<h2>Ce téléphone</h2><div class="liste">
    <div class="item"><span class="grow">Notifications</span>${etatNotif}</div>
    <div class="item"><span class="grow">Accès</span><b>coach (${esc(d.nom)})</b></div>
    <div class="item"><span class="grow">Version</span><span class="muted" id="version">${esc(etat.versionApp || "…")}</span></div></div>
    <div class="stack mt">
      ${perm === "granted" && d.abonnements ? `<button class="btn outline block" data-a="coach-test">${etat.coachTest ? "Envoyée : elle arrive dans les 5 minutes" : "M'envoyer une notification de test"}</button>`
        : retablir ? `<button class="btn outline block" data-a="coach-notifs">Rétablir maintenant</button>`
        : `<button class="btn block hero-btn" data-a="coach-notifs">Activer les notifications</button>`}
      <button class="btn ghost block" data-a="changer-lien">Changer de compte</button></div>`;
  if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage("version");
  return h + ongletsCoach("reglages");
}


/* ======================= VIDÉOS DES ÉLÈVES (lecture) ===================== */

const COACH_VIDEOS_GARDEES = 8;   // vidéos gardées sur le téléphone de Félix (≈ 10 Mo chacune)

function coachTexteProgres(p) {
  return "Chargement… " + Math.floor((p || 0) * 100) + " %";
}

/** Déjà téléchargée ? Alors elle se lit tout de suite, même sans réseau. */
async function coachVideoDuTelephone(fichier) {
  etat.coachVideos[fichier] = { verif: true };
  let blob = null;
  try { blob = await kvGet("videocoach-" + fichier); } catch (err) {}
  if (blob && blob.size) etat.coachVideos[fichier] = { url: URL.createObjectURL(blob) };
  else delete etat.coachVideos[fichier];
  if (blob && blob.size && etat.vue === "coachCarte") rendre();
}

async function coachTelechargerVideo(fichier) {
  const v = etat.coachVideos[fichier];
  if (v && (v.url || (v.progres !== undefined && !v.erreur))) return;
  if (!navigator.onLine) { toast("Pas de réseau : la vidéo se charge avec le réseau.", 4000); return; }
  etat.coachVideos[fichier] = { progres: 0 };
  rendre();
  const c = etat.config, morceaux = [];
  let debut = 0, taille = 1, mime = "video/mp4";
  try {
    while (debut < taille) {
      const r = await fetch(c.url + "?api=videoCoach&coach=" + encodeURIComponent(c.cle) +
                            "&fichier=" + encodeURIComponent(fichier) + "&debut=" + debut, { redirect: "follow" });
      const rep = await r.json();
      if (!rep.ok) throw new Error(rep.erreur || "réponse inattendue");
      const b = atob(rep.base64), o = new Uint8Array(b.length);
      for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i);
      if (!o.length) throw new Error("morceau vide");
      morceaux.push(o);
      taille = rep.taille; mime = rep.mime || mime; debut += o.length;
      etat.coachVideos[fichier] = { progres: debut / taille };
      const el = document.getElementById("coach-video-prog");
      if (el) el.textContent = coachTexteProgres(debut / taille);
    }
    const blob = new Blob(morceaux, { type: mime });
    try {
      await kvSet("videocoach-" + fichier, blob);
      const liste = ((await kvGet("videoscoach")) || []).filter((x) => x !== fichier);
      liste.unshift(fichier);
      for (const vieux of liste.splice(COACH_VIDEOS_GARDEES)) await kvDel("videocoach-" + vieux);
      await kvSet("videoscoach", liste);
    } catch (err) { /* plein : elle se lit quand même, elle sera rechargée la prochaine fois */ }
    etat.coachVideos[fichier] = { url: URL.createObjectURL(blob) };
  } catch (err) {
    etat.coachVideos[fichier] = { erreur: "Vidéo pas chargée : " + err.message + ". Réessaie, ou ouvre-la dans Drive." };
  }
  if (etat.vue === "coachCarte") rendre();
}


/* =============================== ACTIONS ================================ */

function coachOuvrirCarte(id, remplacer) {
  const c = coachCartes().find((x) => x.id === id);
  if (!c) { toast("Cette carte a déjà été traitée."); return; }
  if (c.type === "finie" || c.type === "video") { etat.coachCarte = id; remplacer ? allerA("coachCarte") : naviguer("coachCarte"); return; }
  if (c.detail && c.detail.classeur && c.type === "alerte") { etat.coachEleve = c.detail.classeur; if (c.detail.motif === "muscles") etat.ficheOnglet = "muscles"; naviguer("coachFiche"); return; }
  allerA("coachTraiter");
}

/** Retire la carte tout de suite ; la remet si le serveur refuse. */
async function coachFermerCarte(id, op, donnees, message) {
  const d = etat.coach;
  const avant = d.cartes;
  d.cartes = d.cartes.filter((c) => c.id !== id);
  coachBadge();
  rendre();
  try {
    const r = await coachPost(op, Object.assign({ id: id }, donnees || {}));
    if (!r.ok) throw new Error(r.erreur || "refusé");
    kvSet("coach", d);
    if (message) toast(message);
  } catch (err) {
    d.cartes = avant;
    coachBadge();
    rendre();
    toast("Pas enregistré (" + err.message + "). Réessaie avec du réseau.", 5000);
  }
}

async function activerNotifications() {
  if (estIOS() && !estInstallee()) { toast("Installe d'abord l'app sur l'écran d'accueil (Partager → Sur l'écran d'accueil).", 6000); return; }
  if (!("Notification" in window) || !("PushManager" in window) || !navigator.serviceWorker) {
    toast("Ce navigateur ne gère pas les notifications.", 5000); return;
  }
  const vapid = etat.coach && etat.coach.vapid;
  if (!vapid) { toast("Notifications pas encore prêtes côté serveur (VPS). Réessaie plus tard.", 6000); return; }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { toast("Notifications refusées : réactive-les dans les réglages du téléphone.", 6000); rendre(); return; }
  try {
    const r = await abonnerEtEnvoyer(vapid, (json) => coachPost("abonner", { abonnement: json, appareil: appareil() }));
    if (!r.ok) throw new Error(r.erreur);
    etat.coach.abonnements = r.abonnements;
    kvSet("coach", etat.coach);
    toast("Notifications activées.");
  } catch (err) {
    toast("Activation impossible : " + err.message, 6000);
  }
  rendre();
}

/** Abonnement de ce téléphone ; recréé si la clé du serveur a changé. */
async function abonnementPush(vapid) {
  const reg = await navigator.serviceWorker.ready;
  const cle = octetsCle(vapid);
  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    const actuelle = sub.options && sub.options.applicationServerKey;
    const meme = actuelle && new Uint8Array(actuelle).every((o, i) => o === cle[i]);
    if (!meme) { await sub.unsubscribe(); sub = null; }
  }
  return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cle });
}

/**
 * Abonne ce téléphone et donne l'abonnement au serveur (envoyer(json) → réponse).
 * Le serveur répond { mort: true } s'il a déjà vu cette adresse refusée (410) :
 * Chrome Android renouvelle parfois l'abonnement sans prévenir la page et peut
 * garder l'ancienne adresse ; on la jette et on en recrée une (v1.16.1).
 */
async function abonnerEtEnvoyer(vapid, envoyer) {
  let sub = await abonnementPush(vapid);
  let r = await envoyer(sub.toJSON());
  if (r && r.mort) {
    try { await sub.unsubscribe(); } catch (err) {}
    sub = await abonnementPush(vapid);
    r = await envoyer(sub.toJSON());
  }
  return r;
}

/**
 * Au lancement et au retour dans l'app (30 min au plus souvent), si la permission
 * est donnée : l'abonnement est redonné au serveur, sans rien demander. Rattrape
 * un abonnement renouvelé par le navigateur (l'app affichait « Activer »).
 */
async function coachReabonner(retour) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted" || !etat.coach || !etat.coach.vapid) return;
    if (retour && etat.coach.abonnements && Date.now() - (etat.coachReabonneA || 0) < 30 * 60000) return;
    if (Date.now() - (etat.coachReabonneA || 0) < 10000) return;      // un essai à la fois (l'écran se redessine)
    etat.coachReabonneA = Date.now();
    const r = await abonnerEtEnvoyer(etat.coach.vapid, (json) => coachPost("abonner", { abonnement: json, appareil: appareil() }));
    if (r && r.ok && etat.coach.abonnements !== r.abonnements) { etat.coach.abonnements = r.abonnements; kvSet("coach", etat.coach); rendre(); }
  } catch (err) {}
}

function appareil() {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : "Ordinateur";
}

const ACTIONS_COACH = {
  "coach-onglet": (d) => allerA(d.vue),
  "coach-actualiser": () => { coachCharger(); rendre(); },
  "coach-eleve": (d) => { etat.coachEleve = d.id; etat.musclesHeures = 0; etat.muscleSel = 0; if (d.onglet) etat.ficheOnglet = d.onglet; naviguer("coachFiche"); },
  "fiche-onglet": (d) => { etat.ficheOnglet = d.k; rendre(); },
  "muscle": (d) => { etat.muscleSel = Number(d.g); majMuscles(); },
  "muscles-aide": () => { etat.musclesAide = !etat.musclesAide; rendre(); },
  "coach-carte": (d) => coachOuvrirCarte(d.id, false),
  "coach-traiter": (d) => {
    if (d.retour) history.back();
    coachFermerCarte(d.id, "traiter");
  },
  "coach-reporter": (d) => {
    const demain = new Date(); demain.setDate(demain.getDate() + 1); demain.setHours(8, 0, 0, 0);
    coachFermerCarte(d.id, "reporter", { jusqu: demain.getTime() }, "Reporté à demain matin.");
  },
  "coach-whatsapp": (d) => {
    const c = coachCartes().find((x) => x.id === d.id);
    const e = c && coachEleve(c.detail.classeur);
    if (!c || !e || !e.tel) return;
    const msg = etat.coachMessage[c.id] ?? messageWhatsApp(c, prenomDe(c.eleve));
    window.open(lienWhatsApp(e.tel, msg), "_blank", "noopener");
  },
  "coach-video": (d) => {
    const c = coachCartes().find((x) => x.id === d.id);
    if (!c || !c.detail) return;
    if (c.detail.fichier) coachTelechargerVideo(c.detail.fichier);
    else if (c.detail.lien) window.open(c.detail.lien, "_blank", "noopener");
  },
  "coach-classeur": (d) => { const e = coachEleve(d.id); if (e && e.url) window.open(e.url, "_blank", "noopener"); },
  "coach-notifs": () => activerNotifications(),
  "coach-test": async () => {
    try { const r = await coachPost("test"); if (!r.ok) throw new Error(r.erreur); etat.coachTest = true; rendre(); }
    catch (err) { toast("Pas envoyée : " + err.message, 5000); }
  },
  "coach-notif": async (d) => {
    const n = Object.assign({}, etat.coach.notif);
    n[d.k] = !n[d.k];
    const avant = etat.coach.notif;
    etat.coach.notif = n;
    rendre();
    try { const r = await coachPost("notif", { notif: n }); if (!r.ok) throw new Error(r.erreur); kvSet("coach", etat.coach); }
    catch (err) { etat.coach.notif = avant; rendre(); toast("Pas enregistré : " + err.message, 5000); }
  },
  "coach-relance": (d) => coachRegle("relanceJours", Math.min(30, Math.max(2, etat.coach.regles.relanceJours + d.v)))
};

async function coachRegle(k, v) {
  const avant = etat.coach.regles;
  etat.coach.regles = Object.assign({}, avant, { [k]: v });
  rendre();
  try { const r = await coachPost("regles", { regles: etat.coach.regles }); if (!r.ok) throw new Error(r.erreur); kvSet("coach", etat.coach); }
  catch (err) { etat.coach.regles = avant; rendre(); toast("Pas enregistré : " + err.message, 5000); }
}

// Saisies de l'app coach (les écouteurs d'app.js ne connaissent pas ces champs).
document.addEventListener("input", (ev) => {
  const el = ev.target;
  if (el.dataset && el.dataset.in === "coach-message") etat.coachMessage[el.dataset.id] = el.value;
});
document.addEventListener("change", (ev) => {
  const el = ev.target;
  if (el.dataset && el.dataset.in === "coach-regle") coachRegle(el.dataset.k, Number(el.value));
});
