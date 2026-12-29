/*
 * Envoi de la file vers la page web du Pilotage : séances faites dans l'app
 * (action « enregistrer », champ envoi) et, depuis le suivi de charge, séances
 * déclarées (« declarer ») ou programmées modifiées (« programmee ») : champs
 * action + donnees. Une correction de RPE est un « enregistrer » avec rpeSeul.
 * Appelé par la page (ouverture, retour du réseau, fin de séance) ET par le
 * service worker (Background Sync : Android envoie même l'app fermée).
 *
 * Un envoi n'est retiré de la file qu'après une réponse « ok » du serveur.
 * Erreur réseau → on s'arrête et on réessaiera plus tard ; refus du serveur
 * (séance introuvable…) → l'envoi est marqué « refusé » et attend l'élève.
 * Le serveur ignore un envoi déjà traité (même id) : renvoyer est sans risque.
 *
 * Vidéo pour Félix (action « videoEleve ») : envoyée par morceaux de 4 Mo
 * (envoyerVideo_), après les autres envois pour ne pas les retarder. Le serveur
 * dit à chaque fois ce que Drive a reçu ; une coupure reprend de là.
 */
const VIDEO_MORCEAU = 4 * 1024 * 1024;     // multiple de 256 Ko, exigé par Drive
let envoiEnCours = null;

function envoyerFile() {
  if (!envoiEnCours) {
    envoiEnCours = envoyerFile_().finally(function () { envoiEnCours = null; });
  }
  return envoiEnCours;
}

async function envoyerFile_() {
  const config = await kvGet("config");
  const bilan = { envoyes: 0, rapports: [] };
  if (!config) return bilan;

  const file = await envoisTous();
  const estVideo = (e) => e.action === "videoEleve";
  for (const e of file.filter((x) => !estVideo(x)).concat(file.filter(estVideo))) {
    if (e.refuse) continue;

    if (config.demo) {
      // Démo : rien ne part, on garde l'envoi de séance pour l'afficher.
      if (!e.action) await kvSet("demoEnvoi", e.envoi);
      if (estVideo(e)) { await videoEnvoiDel(e.id); bilan.videos = (bilan.videos || 0) + 1; }
      await envoiSupprimer(e.id);
      bilan.envoyes++;
      continue;
    }

    if (estVideo(e)) {
      if (!(await envoyerVideo_(config, e, bilan))) break;   // pas de réseau : la suite attendra
      continue;
    }

    let rep;
    try {
      const corps = e.action
        ? Object.assign({ action: e.action, cle: config.cle }, e.donnees)
        : { action: "enregistrer", cle: config.cle, envoi: e.envoi };
      rep = await posterJSON(config.url, corps);
    } catch (err) {
      e.essais = (e.essais || 0) + 1;
      e.erreur = "Pas de réseau (" + err.message + ")";
      await envoiMettre(e);
      break;
    }
    if (rep && rep.ok) {
      await envoiSupprimer(e.id);
      bilan.envoyes++;
      if (e.action) bilan.charge = true;    // la charge affichée est à relire
      if (e.envoi && e.envoi.rpeSeul) bilan.corrections = (bilan.corrections || 0) + 1;
      if (rep.rapport) bilan.rapports.push({ resume: e.resume, rapport: rep.rapport });
    } else {
      e.refuse = true;
      e.erreur = (rep && rep.erreur) || "Réponse inattendue du serveur";
      await envoiMettre(e);
    }
  }
  if (bilan.rapports.length) await kvSet("derniersRapports", bilan.rapports);
  return bilan;
}

/**
 * Envoie une vidéo morceau par morceau. Renvoie false s'il faut s'arrêter là
 * (pas de réseau, ou le même fichier part déjà depuis l'autre contexte : page
 * ou service worker), true sinon (envoyée, ou refusée et marquée comme telle).
 */
async function envoyerVideo_(config, e, bilan) {
  const blob = await videoEnvoiGet(e.id);
  if (!blob) {
    // Base vidée par le téléphone : l'envoi est revenu de la copie de secours, sans le fichier.
    e.refuse = true;
    e.erreur = "La vidéo n'est plus sur le téléphone : refilme-la.";
    await envoiMettre(e);
    return true;
  }
  let debut = e.recu || 0;     // le serveur corrige si Drive n'a pas exactement ça
  for (let tours = 0; tours < 400; tours++) {
    if (typeof self.surProgresVideo === "function") self.surProgresVideo(e.id, debut / blob.size);
    let rep;
    try {
      const morceau = blob.slice(debut, debut + VIDEO_MORCEAU);
      rep = await posterJSON(config.url, {
        action: "videoEleve", cle: config.cle, id: e.id, meta: e.donnees,
        debut: debut, base64: await enBase64(morceau)
      });
    } catch (err) {
      e.essais = (e.essais || 0) + 1;
      e.erreur = "Pas de réseau (" + err.message + ")";
      await envoiMettre(e);
      if (typeof self.surProgresVideo === "function") self.surProgresVideo(e.id, null);
      return false;
    }
    if (!rep || !rep.ok) {
      e.refuse = true;
      e.erreur = (rep && rep.erreur) || "Réponse inattendue du serveur";
      await envoiMettre(e);
      return true;
    }
    if (rep.occupe) {
      if (typeof self.surProgresVideo === "function") self.surProgresVideo(e.id, null);
      return false;
    }
    if (rep.fini) {
      await videoEnvoiDel(e.id);
      await envoiSupprimer(e.id);
      bilan.envoyes++;
      bilan.videos = (bilan.videos || 0) + 1;
      if (typeof self.surProgresVideo === "function") self.surProgresVideo(e.id, null);
      return true;
    }
    debut = Number(rep.recu) || 0;
    e.recu = debut;
    e.erreur = "";
    await envoiMettre(e);
  }
  return false;
}

/** Copie une vidéo du Drive sur le téléphone (page et service worker). */
async function copierVideo(config, yt) {
  const r = await fetch(config.url + "?api=video&cle=" + encodeURIComponent(config.cle) +
                        "&yt=" + encodeURIComponent(yt));
  const rep = await r.json();
  if (!rep.ok) throw new Error(rep.erreur);
  const blob = await (await fetch("data:" + rep.mime + ";base64," + rep.base64)).blob();
  await videoSet({ yt: yt, blob: blob, taille: blob.size, date: Date.now() });
}

/*
 * Notification « nouvelle séance » reçue (v1.28.0) : le service worker relit le
 * programme tout de suite, app fermée comprise. Avant, il n'était relu qu'au
 * démarrage de l'app : revenue de l'arrière-plan par la notification, elle
 * montrait l'ancien programme jusqu'à « Actualiser » (Melchior, 2026-12-29),
 * et une notification reçue à la maison ne servait à rien dans une salle sans
 * réseau.
 * Rend le programme, ou null si rien n'a été gardé.
 */
async function prechargerProgramme() {
  const config = await kvGet("config");
  if (!config || config.demo || config.coach || !config.url || !config.cle) return null;
  // Correction de RPE pas encore partie : seule la page sait la remettre par-dessus
  // le programme relu (reporterCorrections). On lui laisse la relecture.
  if ((await envoisTous()).some(function (e) { return e.envoi && e.envoi.rpeSeul; })) return null;
  const r = await fetch(config.url + "?api=programme&cle=" + encodeURIComponent(config.cle), { cache: "no-store" });
  const rep = await r.json();
  if (!rep || !rep.ok || !rep.programme) return null;
  await kvSet("programme", rep);
  return rep;
}

/**
 * Vidéos manquantes de la semaine en tête, comme le fait l'app à son ouverture
 * (preparerSemaineEnCours). Au mieux : on s'arrête à `fin` (le système ne laisse
 * pas un service worker tourner longtemps), l'app complète à sa prochaine ouverture.
 * @return {number} vidéos copiées
 */
async function prechargerVideos(prog, fin) {
  const config = await kvGet("config");
  const c = typeof navigator !== "undefined" && navigator.connection;
  const sem = prog && prog.programme && prog.programme.semaines && prog.programme.semaines[0];
  if (!config || !sem || (c && c.saveData)) return 0;
  const deja = new Set(await videoCles());
  const yts = [];
  (sem.seances || []).forEach(function (s) {
    (s.exos || []).forEach(function (x) {
      if (x.yt && x.video && !deja.has(x.yt) && yts.indexOf(x.yt) === -1) yts.push(x.yt);
    });
  });
  let copiees = 0;
  const ouvrier = async function () {
    while (yts.length && Date.now() < fin) {
      const yt = yts.shift();
      try { await copierVideo(config, yt); copiees++; } catch (err) {}   // l'app réessaiera
    }
  };
  await Promise.all([ouvrier(), ouvrier()]);
  return copiees;
}

/** Blob → base64, sans FileReader (absent du service worker de certains navigateurs). */
async function enBase64(blob) {
  const o = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < o.length; i += 0x8000) bin += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** POST en text/plain : pas de requête préalable CORS, qu'Apps Script refuse. */
async function posterJSON(url, donnees) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(donnees),
    redirect: "follow"
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
