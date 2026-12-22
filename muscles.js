/*
 * Fatigue musculaire d'un élève, dans l'app de Félix (fiche élève, 2026-12-19).
 *
 * Le Pilotage envoie, par élève, `muscles` = séances faites des 14 derniers jours
 * avec les muscles de chaque exo (colonne « Muscles » du glossaire), voir
 * musclesPourApp_ dans src/pilotage/Code.gs. Le calcul est fait ICI, à l'heure du
 * téléphone : la fatigue baisse toute seule avec le temps, même sans réseau, et
 * le curseur « Voir dans » montre la suite. Même calcul que fatigueMuscles_ du
 * Pilotage (carte « séance sur des muscles encore fatigués ») : garder les deux
 * alignés, tests/test_coach.js les compare.
 *
 * Modèle (inspiré d'openGym, réglé d'après les études de récupération) :
 *   séries dures = séries faites × poids de l'effort (RPE ≤ 4 → 0,3 ; 7 à 9 → 1 ; 10 → 1,3) ;
 *   muscle principal 100 %, secondaire 50 % ; sport : une série par 15 min ;
 *   par séance et par muscle : min(séries, 12) / 8 ; chaque séance s'efface avec
 *   une demi-vie de 24 h (bras, épaules, gainage), 30 h (pectoraux, dos, trapèzes)
 *   ou 36 h (jambes, lombaires), × 1,5 pour un exo nouveau ;
 *   score = 1 − e^(−somme) ; prêt < 0,25 ≤ récupère ≤ 0,5 < fatigué.
 *
 * Le corps : rendus 3D (Blender, modèle Z-Anatomy d'après BodyParts3D, CC BY-SA 4.0,
 * voir corps/LICENCE.txt), trois teintes par vue (gris, cuivre, orange) + une
 * carte des muscles (rouge = n° de groupe × 12). Le canvas compose l'image de
 * l'élève pixel par pixel : rien n'est demandé à un serveur.
 */

const MUSCLES = ["traps", "epaules", "pectoraux", "dos", "biceps", "triceps", "avantbras", "abdos", "obliques",
  "lombaires", "fessiers", "quadriceps", "ischios", "adducteurs", "mollets", "tibias"];
const NOMS_MUSCLES = { traps: "Trapèzes", epaules: "Épaules", pectoraux: "Pectoraux", dos: "Dos", biceps: "Biceps",
  triceps: "Triceps", avantbras: "Avant-bras", abdos: "Abdos", obliques: "Obliques", lombaires: "Lombaires",
  fessiers: "Fessiers", quadriceps: "Quadriceps", ischios: "Ischios", adducteurs: "Adducteurs", mollets: "Mollets", tibias: "Tibias" };
const DEMI_VIE_MUSCLES = { biceps: 24, triceps: 24, avantbras: 24, epaules: 24, abdos: 24, obliques: 24,
  pectoraux: 30, dos: 30, traps: 30,
  fessiers: 36, quadriceps: 36, ischios: 36, adducteurs: 36, mollets: 36, tibias: 36, lombaires: 36 };
const FATIGUE = { secondaire: 0.5, echec: 1.3, nouveau: 1.5, plafond: 12, parUnite: 8, minutesParSerie: 15, pret: 0.25, fatigue: 0.5 };
const ETATS_MUSCLE = ["Prêt", "Récupère", "Fatigué"];
const JOURS_COURTS = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];

function poidsEffort(rpe) {
  const r = Number(rpe) || 0;
  return r >= 10 ? FATIGUE.echec : r >= 7 ? 1 : r <= 4 ? 0.3 : 0.3 + 0.7 * (r - 4) / 3;
}
const virgule = (x, n) => x.toFixed(n).replace(".", ",");
const groupesDe = (txt) => String(txt || "").split(".").filter(String).map((n) => MUSCLES[Number(n) - 1]).filter(Boolean);

function jourMuscle(t) {
  const d = new Date(t);
  return JOURS_COURTS[d.getDay()] + " " + String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0");
}
function quandMuscle(t) { const d = new Date(t); return jourMuscle(t) + ", " + d.getHours() + " h"; }
function dureeCourte(h) {
  if (h < 1) return "moins d'1 h";
  let j = Math.floor(h / 24), r = Math.round(h - j * 24);
  if (r === 24) { j++; r = 0; }
  return [j ? j + " j" : "", r ? r + " h" : ""].filter(Boolean).join(" ");
}

const kilos = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, "\u202f") + " kg";

/**
 * Total d'un muscle sur les séances reçues (14 derniers jours), demandé par Félix le 2026-12-22 :
 * séries faites, kilos soulevés (séries × reps × charge) et RPE moyen (pondéré par les séries).
 * Exos où le muscle est principal ; les séries en secondaire sont comptées à part. Pour lire,
 * pas pour calculer : les kilos n'entrent pas dans le score de fatigue.
 * @return {{series, kg, sansKg (exos sans kilos calculables), exos, rpe, secondaires, sports (min)}}
 */
function totauxMuscle(m, g) {
  const r = { series: 0, kg: 0, sansKg: 0, exos: 0, rpe: 0, secondaires: 0, sports: 0 };
  (m.s || []).forEach((x) => x[3].forEach((e) => {
    if (groupesDe(e[4]).includes(g)) r.secondaires += e[1];
    if (!groupesDe(e[3]).includes(g)) return;
    r.exos++; r.series += e[1]; r.rpe += e[1] * e[2];
    if (typeof e[6] === "number") r.kg += e[6]; else r.sansKg++;
  }));
  (m.sp || []).forEach((x) => { if ((x[4] || {})[g]) r.sports += x[2]; });
  r.rpe = r.series ? r.rpe / r.series : 0;
  return r;
}

/**
 * Fatigue de chaque muscle au temps t (ms).
 * @param {{s: Array, sp: Array}} m  données du Pilotage (musclesPourApp_)
 * @return {Object<string, {somme, score, etat, pretDans (h), apports: Array<{jour, lignes, bilan}>}>}
 */
function fatigueMuscles(m, t) {
  const res = {};
  MUSCLES.forEach((g) => { res[g] = { somme: 0, apports: [], termes: [] }; });
  const ajouter = (quand, titre, parMuscle, lignes, nouveaux) => {
    if (quand > t) return;
    Object.keys(parMuscle).forEach((g) => {
      const T = DEMI_VIE_MUSCLES[g] * (nouveaux[g] ? FATIGUE.nouveau : 1);
      const u = Math.min(parMuscle[g], FATIGUE.plafond) / FATIGUE.parUnite;
      const age = (t - quand) / 3600000, reste = Math.pow(0.5, age / T);
      res[g].somme += u * reste;
      res[g].termes.push({ t: quand, u, T });
      // Bilan court : les séries de la séance sont déjà sur les lignes au-dessus, inutile de les redire.
      res[g].apports.push({ quand, val: u * reste, jour: jourMuscle(quand) + " · " + titre, lignes: lignes[g] || [],
        bilan: virgule(u, 2) + " u · il en reste " + Math.round(reste * 100) + " % après " + dureeCourte(age) +
               " (demi-vie " + Math.round(T) + " h" + (nouveaux[g] ? ", exo nouveau" : "") + ") = " + virgule(u * reste, 2) });
    });
  };
  (m.s || []).forEach((x) => {
    const parMuscle = {}, lignes = {}, nouveaux = {};
    x[3].forEach((e) => {
      const dures = e[1] * poidsEffort(e[2]);
      [[e[3], 1], [e[4], FATIGUE.secondaire]].forEach(([liste, part]) => {
        groupesDe(liste).forEach((g) => {
          const v = dures * part, notes = [];
          parMuscle[g] = (parMuscle[g] || 0) + v;
          if (e[2] >= 10) notes.push("échec × " + virgule(FATIGUE.echec, 1));
          if (part < 1) notes.push("secondaire " + Math.round(part * 100) + " %");
          if (e[5]) { nouveaux[g] = true; notes.push("exo nouveau"); }
          (lignes[g] = lignes[g] || []).push(e[0] + " · " + e[1] + " série" + (e[1] > 1 ? "s" : "") + (e[6] ? " · " + kilos(e[6]) : "") + " · RPE " + fmtNum(e[2]) +
            " → " + virgule(v, 1) + (notes.length ? " (" + notes.join(", ") + ")" : ""));
        });
      });
    });
    ajouter(x[0], x[1], parMuscle, lignes, nouveaux);
  });
  (m.sp || []).forEach((x) => {
    const parMuscle = {}, lignes = {};
    Object.keys(x[4] || {}).forEach((g) => {
      parMuscle[g] = x[2] / FATIGUE.minutesParSerie * poidsEffort(x[3]) * x[4][g];
      lignes[g] = [x[2] + " min · RPE " + fmtNum(x[3]) + " → " + virgule(parMuscle[g], 1) + " séries équivalentes"];
    });
    ajouter(x[0], x[1], parMuscle, lignes, {});
  });
  const fPret = -Math.log(1 - FATIGUE.pret);
  const somme = (l, h) => l.reduce((s, x) => (h < x.t ? s : s + x.u * Math.pow(0.5, (h - x.t) / 3600000 / x.T)), 0);
  MUSCLES.forEach((g) => {
    const r = res[g];
    r.apports.sort((a, b) => a.quand - b.quand);   // séances puis sports mêlés : dans l'ordre où ils ont eu lieu
    r.score = 1 - Math.exp(-r.somme);
    r.etat = r.score > FATIGUE.fatigue ? 2 : r.score >= FATIGUE.pret ? 1 : 0;
    r.pretDans = 0;
    if (r.somme > fPret) { let d = 0; while (d < 720 && somme(r.termes, t + d * 3600000) > fPret) d += 0.25; r.pretDans = d; }
  });
  return res;
}


/* ============================ CORPS 3D (canvas) =========================== */

const CORPS_FOND = [13, 15, 19];
const CORPS = { vues: null, charge: null, erreur: false };

function chargerImage(src) {
  return new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = src; });
}

/** Charge et prépare les deux vues une fois (≈ 0,7 Mo, gardées en cache par le service worker). */
function chargerCorps() {
  if (CORPS.vues || CORPS.charge) return CORPS.charge;
  const vue = (v) => Promise.all(["gris", "cuivre", "orange", "ids"].map((n) => chargerImage("corps/" + v + "_" + n + (n === "ids" ? ".png" : ".jpg"))))
    .then(([gris, cuivre, orange, ids]) => preparerVue({ gris, cuivre, orange, ids }));
  CORPS.charge = Promise.all([vue("face"), vue("dos")])
    .then(([face, dos]) => { CORPS.vues = { face, dos }; brancherCorps(); })
    .catch(() => { CORPS.erreur = true; CORPS.charge = null; });
  return CORPS.charge;
}

function preparerVue(imgs) {
  const w = imgs.ids.naturalWidth, h = imgs.ids.naturalHeight, c = document.createElement("canvas");
  c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true });
  const lire = (im) => { x.clearRect(0, 0, w, h); x.drawImage(im, 0, 0); return x.getImageData(0, 0, w, h).data; };
  const ids = lire(imgs.ids), n = w * h, grp = new Uint8Array(n), corps = new Uint8Array(n);
  const sx = {}, sy = {}, nb = {};   // centres par groupe et par moitié d'image (« g12 » à gauche, « d12 » à droite)
  for (let i = 0; i < n; i++) {
    corps[i] = ids[i * 4 + 3] > 127 ? 1 : 0;
    const g = corps[i] ? Math.round(ids[i * 4] / 12) : 0;
    grp[i] = g;
    if (g) { const k = (i % w < w / 2 ? "g" : "d") + g; sx[k] = (sx[k] || 0) + i % w; sy[k] = (sy[k] || 0) + Math.floor(i / w); nb[k] = (nb[k] || 0) + 1; }
  }
  const centres = {};
  Object.keys(nb).forEach((k) => { centres[k] = { x: sx[k] / nb[k], y: sy[k] / nb[k], n: nb[k] }; });
  return { w, h, grp, corps, couches: [lire(imgs.gris), lire(imgs.cuivre), lire(imgs.orange)], centres };
}

function flouBoite(m, w, h, r) {
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -r; k <= r; k++) s += m[y * w + Math.min(w - 1, Math.max(0, x + k))]; t[y * w + x] = s / (2 * r + 1); }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -r; k <= r; k++) s += t[Math.min(h - 1, Math.max(0, y + k)) * w + x]; o[y * w + x] = s / (2 * r + 1); }
  return o;
}

/** etats[n° de groupe] = 0 prêt, 1 récupère, 2 fatigué ; sel = n° du groupe choisi (contour blanc). */
function dessinerVue(canvas, v, etats, sel, traits) {
  const { w, h } = v, ctx = canvas.getContext("2d"), out = ctx.createImageData(w, h), d = out.data;
  // Halo orange autour des muscles fatigués, calculé au quart de la taille (ctx.filter manque sur Safari).
  const q = 4, qw = Math.ceil(w / q), qh = Math.ceil(h / q);
  let m = new Float32Array(qw * qh);
  for (let y = 0; y < h; y += q) for (let x = 0; x < w; x += q) { const g = v.grp[y * w + x]; if (g && etats[g] === 2) m[(y / q) * qw + x / q] = 1; }
  m = flouBoite(flouBoite(m, qw, qh, 3), qw, qh, 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = i * 4, g = v.grp[i];
    if (!v.corps[i]) {
      const a = Math.min(1, m[Math.floor(y / q) * qw + Math.floor(x / q)] * 1.6);
      d[p] = CORPS_FOND[0] + a * 230; d[p + 1] = CORPS_FOND[1] + a * 90; d[p + 2] = CORPS_FOND[2] + a * 10; d[p + 3] = 255;
      continue;
    }
    const src = v.couches[g ? etats[g] || 0 : 0];
    let r = src[p], gg = src[p + 1], b = src[p + 2];
    if (g && g === sel) {
      let bord = false;
      for (let k = 1; k <= 3 && !bord; k++) {
        if (v.grp[i - k] !== g || v.grp[i + k] !== g || v.grp[i - k * w] !== g || v.grp[i + k * w] !== g) bord = true;
      }
      if (bord) { r = gg = b = 255; } else { r = Math.min(255, r * 1.35 + 18); gg = Math.min(255, gg * 1.35 + 18); b = Math.min(255, b * 1.35 + 22); }
    }
    d[p] = r; d[p + 1] = gg; d[p + 2] = b; d[p + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  traits.forEach((t) => {
    ctx.strokeStyle = t.couleur; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(t.ex, t.ey); ctx.stroke();
    ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(t.x, t.y, 9, 0, 7); ctx.fill();
    ctx.strokeStyle = "#f07a26"; ctx.lineWidth = 5; ctx.stroke();
  });
}

/** N° du groupe sous le doigt (le plus proche dans un carré de 12 px, les muscles fins sont durs à viser). */
function groupeSous(v, fx, fy) {
  const x = Math.round(fx * v.w), y = Math.round(fy * v.h);
  let best = 0, dmin = 1e9;
  for (let dy = -12; dy <= 12; dy += 2) for (let dx = -12; dx <= 12; dx += 2) {
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= v.w || yy >= v.h) continue;
    const g = v.grp[yy * v.w + xx], dd = dx * dx + dy * dy;
    if (g && dd < dmin) { dmin = dd; best = g; }
  }
  return best;
}


/* ================================ ÉCRAN =================================== */

const COULEURS_ETAT = ["#3b3f47", "#8a4a28", "#f07a26"];

/** Étiquettes et traits : les muscles fatigués (4 au plus) + celui qui est choisi, du côté où on les voit le mieux. */
function etiquettesCorps(res, sel, largeur) {
  if (!CORPS.vues) return { etiq: [], traits: { face: [], dos: [] } };
  const S = (largeur || 195) / 600;   // pixels affichés par pixel d'image
  const cibles = MUSCLES.filter((g) => res[g].etat === 2).sort((a, b) => res[b].score - res[a].score).slice(0, 4);
  const gs = MUSCLES[sel - 1];
  if (gs && cibles.indexOf(gs) < 0) cibles.push(gs);
  const cotes = { face: [], dos: [] };
  cibles.forEach((g) => {
    const i = MUSCLES.indexOf(g) + 1, f = CORPS.vues.face.centres["g" + i], d = CORPS.vues.dos.centres["d" + i];
    const vue = (f ? f.n : 0) >= (d ? d.n : 0) ? "face" : "dos", c = vue === "face" ? f : d;
    if (c) cotes[vue].push({ g, i, c });
  });
  const etiq = [], traits = { face: [], dos: [] };
  ["face", "dos"].forEach((vue) => {
    let dernier = -1e9;
    cotes[vue].sort((a, b) => a.c.y - b.c.y).forEach((o) => {
      const y = Math.max(o.c.y * S, dernier + 18); dernier = y;
      const choisi = o.i === sel;
      etiq.push(`<span class="corps-etiq" style="top:${Math.round(y - 15)}px;${vue === "face" ? "left:6px" : "right:6px"};color:${choisi ? "#fff" : "#f7b37a"}">${esc(NOMS_MUSCLES[o.g].toUpperCase())}</span>`);
      traits[vue].push({ x: o.c.x, y: o.c.y, ex: vue === "face" ? 0 : 600, ey: y / S, couleur: choisi ? "#ffffff" : "#f0a060" });
    });
  });
  return { etiq, traits };
}

/** Total du muscle choisi, en haut de son détail. Ne dépend pas du curseur : c'est du passé. */
function blocTotaux(m, g) {
  const r = totauxMuscle(m, g);
  if (!r.series && !r.secondaires && !r.sports) return "";
  const case_ = (v, nom) => `<div><b class="tnum">${v}</b><span class="xs muted">${nom}</span></div>`;
  const notes = [];
  if (r.secondaires) notes.push((r.series ? "+ " : "") + r.secondaires + " série" + (r.secondaires > 1 ? "s" : "") + " en muscle secondaire");
  if (r.sports) notes.push((r.series || r.secondaires ? "+ " : "") + r.sports + " min de sport");
  if (r.series && r.sansKg) notes.push(r.sansKg === r.exos ? "exos sans charge chiffrée" : "charge inconnue pour " + r.sansKg + " exo" + (r.sansKg > 1 ? "s" : "") + " sur " + r.exos);
  return `<div class="muscle-total"><p class="xs muted">Ces 14 derniers jours</p>
    ${r.series ? `<div class="muscle-chiffres">${case_(r.series, "série" + (r.series > 1 ? "s" : ""))}${case_(r.sansKg === r.exos ? "–" : kilos(r.kg), "soulevés")}${case_(virgule(r.rpe, 1), "RPE moyen")}</div>` : ""}
    ${notes.length ? `<p class="xs muted">${notes.join(" · ")}</p>` : ""}</div>`;
}

/** Partie qui change avec le curseur ou le muscle choisi (le curseur, lui, n'est pas redessiné pendant qu'on le tire). */
function musclesDynamique(e) {
  const m = e.muscles, h = etat.musclesHeures || 0, t = Date.now() + h * 3600000;
  const res = fatigueMuscles(m, t);
  const ordre = MUSCLES.slice().sort((a, b) => res[b].score - res[a].score);
  if (!etat.muscleSel || !res[MUSCLES[etat.muscleSel - 1]]) etat.muscleSel = MUSCLES.indexOf(ordre[0]) + 1;
  const g = MUSCLES[etat.muscleSel - 1], r = res[g];
  const ligne = (k) => {
    const x = res[k], i = MUSCLES.indexOf(k) + 1;
    return `<button class="item muscle-ligne ${i === etat.muscleSel ? "on" : ""}" data-a="muscle" data-g="${i}" aria-pressed="${i === etat.muscleSel}">
      <span class="muscle-pastille" style="background:${COULEURS_ETAT[x.etat]}"></span>
      <span class="grow" style="font-weight:600">${NOMS_MUSCLES[k]}</span>
      <b class="tnum">${virgule(x.score, 2)}</b>
      <span class="xs muted muscle-pret">${x.pretDans ? "prêt dans " + dureeCourte(x.pretDans) : ""}</span></button>`;
  };
  const groupes = [["Fatigués", 2], ["Récupèrent", 1]].map(([titre, k]) => {
    const l = ordre.filter((x) => res[x].etat === k);
    return l.length ? `<h3 class="muscles-titre">${titre}</h3><div class="liste">${l.map(ligne).join("")}</div>` : "";
  }).join("");
  const prets = ordre.filter((x) => res[x].etat === 0).map((x) => NOMS_MUSCLES[x].toLowerCase());
  // Séances qui ne pèsent presque plus rien (< APPORT_NEGLIGEABLE) : une seule ligne en bas, pas
  // le détail (« il en reste 0 % = 0,00 » n'apprend rien au coach et noie celles qui comptent).
  const utiles = r.apports.filter((a) => a.val >= APPORT_NEGLIGEABLE);
  const vieux = r.apports.filter((a) => a.val < APPORT_NEGLIGEABLE);
  const resteVieux = vieux.reduce((s, a) => s + a.val, 0);
  const termes = utiles.map((a) => virgule(a.val, 2)).concat(vieux.length ? [virgule(resteVieux, 2) + " (anciennes)"] : []);
  const detail = `<div class="muscle-detail">
      <div class="row between"><b style="font-size:20px">${esc(NOMS_MUSCLES[g].toUpperCase())}</b>
        <span class="badge" style="background:${COULEURS_ETAT[r.etat]};color:${r.etat === 2 ? "#17213a" : "#fff"}">${ETATS_MUSCLE[r.etat]} · ${virgule(r.score, 2)}</span></div>
      <p class="sm">${r.pretDans ? "Prêt (score sous 0,25) dans " + dureeCourte(r.pretDans) + ", vers " + quandMuscle(t + r.pretDans * 3600000) + ", sans nouvelle séance." : "Prêt : peut être retravaillé."}</p>
      ${blocTotaux(m, g)}
      ${utiles.map((a) => `<div class="muscle-apport"><p class="xs" style="font-weight:700">${esc(a.jour)}</p>
        ${a.lignes.map((l) => `<p class="xs">${esc(l)}</p>`).join("")}<p class="xs accent-txt">${esc(a.bilan)}</p></div>`).join("")}
      ${vieux.length ? `<div class="muscle-apport"><p class="xs muted">${vieux.length === 1 ? "1 séance plus ancienne" : vieux.length + " séances plus anciennes"}
        (${vieux.map((a) => esc(a.jour.split(" · ")[0].split(" ").pop() + " " + a.jour.split(" · ")[1])).join(", ")}) : presque effacée${vieux.length > 1 ? "s" : ""}, ${virgule(resteVieux, 2)} en tout.</p></div>` : ""}
      ${!r.apports.length ? `<p class="xs muted">Pas travaillé ces 14 derniers jours.</p>` : ""}
      ${r.apports.length ? `<p class="xs muted">Somme : ${termes.join(" + ")} = ${virgule(r.somme, 2)} → score = 1 − e^(−${virgule(r.somme, 2)}) = ${virgule(r.score, 2)}.</p>` : ""}
    </div>`;
  const { etiq } = etiquettesCorps(res, etat.muscleSel);
  return { res, etiq: etiq.join(""), liste: detail + groupes + `<p class="xs muted mt">Prêts : ${prets.join(", ") || "aucun"}.</p>` };
}

/**
 * Courbe du muscle choisi sur les 7 jours à venir (5 avant le 2026-12-22, demande de Félix), juste au-dessus du curseur (même largeur) :
 * on voit le score redescendre à travers les zones fatigué / récupère / prêt, la ligne orange
 * suit le curseur. Sans nouvelle séance (ce qui est prévu n'est pas compté).
 * Zones et courbe en SVG étiré (preserveAspectRatio="none") ; jours en HTML pour ne pas déformer le texte.
 */
const COURBE_HEURES = 168;   // aussi le bout du curseur « Voir dans »
// En dessous, une séance ne pèse plus rien de visible sur le score (2 centièmes) : regroupée en une ligne.
const APPORT_NEGLIGEABLE = 0.02;
function courbeMuscle(e) {
  const m = e && e.muscles;
  if (!m || !etat.muscleSel) return "";
  const g = MUSCLES[etat.muscleSel - 1], maintenant = Date.now();
  const termes = fatigueMuscles(m, maintenant)[g].termes;
  const score = (h) => 1 - Math.exp(-termes.reduce((s, x) => s + x.u * Math.pow(0.5, (maintenant + h * 3600000 - x.t) / 3600000 / x.T), 0));
  const H = 60, y = (v) => (H * (1 - Math.min(v, 1))).toFixed(1), x = (h) => (h / COURBE_HEURES * 100).toFixed(2);
  const points = [];
  for (let h = 0; h <= COURBE_HEURES; h += 2) points.push(x(h) + "," + y(score(h)));
  const hc = etat.musclesHeures || 0, sc = score(hc);
  // Minuits et noms des jours (au milieu de chaque journée visible)
  const debut = new Date(maintenant), lignes = [], jours = [];
  for (let j = 0; j <= COURBE_HEURES / 24 + 1; j++) {
    const minuit = new Date(debut.getFullYear(), debut.getMonth(), debut.getDate() + j).getTime();
    const hm = (minuit - maintenant) / 3600000, hs = hm + 24;
    if (hm > 0 && hm < COURBE_HEURES) lignes.push(`<line x1="${x(hm)}" x2="${x(hm)}" y1="0" y2="${H}" class="c-minuit"/>`);
    const a = Math.max(hm, 0), b = Math.min(hs, COURBE_HEURES);
    if (b - a >= 9) jours.push(`<span style="left:${x((a + b) / 2)}%">${j === 0 ? "auj." : new Date(minuit).toLocaleDateString("fr-FR", { weekday: "short" })}</span>`);
  }
  return `<div class="courbe-titre xs"><span>${esc(NOMS_MUSCLES[g])} dans les ${COURBE_HEURES / 24} jours</span><span>sans nouvelle séance</span></div>
    <div class="courbe-zone"><svg viewBox="0 0 100 ${H}" preserveAspectRatio="none" aria-hidden="true">
      <rect x="0" y="0" width="100" height="${y(FATIGUE.fatigue)}" class="c-fatigue"/>
      <rect x="0" y="${y(FATIGUE.fatigue)}" width="100" height="${(y(FATIGUE.pret) - y(FATIGUE.fatigue)).toFixed(1)}" class="c-recupere"/>
      ${lignes.join("")}
      <polyline points="${points.join(" ")}" class="c-courbe"/>
      <line x1="${x(hc)}" x2="${x(hc)}" y1="0" y2="${H}" class="c-curseur"/></svg>
      <span class="c-point" style="left:${x(hc)}%;top:${(1 - Math.min(sc, 1)) * 100}%;background:${COULEURS_ETAT[sc > FATIGUE.fatigue ? 2 : sc >= FATIGUE.pret ? 1 : 0]}"></span>
      <span class="c-seuil" style="top:${(1 - FATIGUE.fatigue) * 100}%">fatigué</span><span class="c-seuil" style="top:${(1 - FATIGUE.pret) * 100}%">prêt ↓</span></div>
    <div class="courbe-jours xs">${jours.join("")}</div>`;
}

/** Bloc « Fatigue musculaire » de la fiche élève. */
function blocMuscles(e) {
  const m = e && e.muscles;
  // Pas encore lu côté Pilotage : le VPS relit l'élève au passage suivant (toutes les 5 min).
  if (!m) return `<div class="card stack mt"><h3>Fatigue musculaire</h3><p class="sm muted">Pas encore calculée : elle arrive au prochain passage (5 min au plus). Actualise ensuite.</p></div>`;
  if (m.erreur) return `<div class="card stack mt"><h3>Fatigue musculaire</h3><p class="sm muted">Lecture impossible : ${esc(m.erreur)}</p></div>`;
  if (!(m.s || []).length && !(m.sp || []).length) {
    return `<div class="card stack mt"><h3>Fatigue musculaire</h3><p class="sm muted">Aucune séance notée ces 14 derniers jours.</p></div>`;
  }
  chargerCorps();
  const h = etat.musclesHeures || 0;
  const dyn = musclesDynamique(e);
  const corps = CORPS.erreur ? `<p class="sm" style="padding:16px;color:#c9ccd3">Corps 3D pas chargé (réseau ?). La liste ci-dessous reste juste.</p>`
    : `<div class="corps"><canvas id="corps-face" width="600" height="1200" data-vue="face" role="img" aria-label="Corps de face : touchez un muscle"></canvas>
       <canvas id="corps-dos" width="600" height="1200" data-vue="dos" role="img" aria-label="Corps de dos : touchez un muscle"></canvas>
       <div id="corps-etiq">${dyn.etiq}</div>${CORPS.vues ? "" : `<span class="corps-charge">Chargement du corps…</span>`}</div>`;
  return `<div class="card muscles mt" id="muscles">
    <div class="row between"><h3>Fatigue <span style="color:#f07a26">musculaire</span></h3>
      <span class="row" style="gap:10px"><span class="xs" id="muscles-quand">${h ? "+ " + dureeCourte(h) : "maintenant"}</span>
      <button class="muscles-aide-btn ${etat.musclesAide ? "on" : ""}" data-a="muscles-aide" aria-expanded="${!!etat.musclesAide}" aria-label="Comment ça marche ?">?</button></span></div>
    ${etat.musclesAide ? aideMuscles() : ""}
    ${corps}
    <label class="row between xs" for="muscles-heures" style="margin-top:10px"><span>Voir dans</span><b id="muscles-dans">${h ? "+ " + dureeCourte(h) + " (" + quandMuscle(Date.now() + h * 3600000) + ")" : "maintenant"}</b></label>
    <div id="muscles-courbe">${courbeMuscle(e)}</div>
    <input id="muscles-heures" type="range" min="0" max="${COURBE_HEURES}" step="6" value="${h}" data-in="muscles-heures">
    <div class="row muscles-legende xs"><span><i style="background:#3b3f47"></i>Prêt</span><span><i style="background:#8a4a28"></i>Récupère</span><span><i style="background:#f07a26"></i>Fatigué</span></div>
    ${m.sansMuscles ? `<p class="xs" style="color:#c9ccd3">${m.sansMuscles} exo${m.sansMuscles > 1 ? "s" : ""} sans muscles au glossaire (colonne Muscles) : pas comptés.</p>` : ""}
    </div><div id="muscles-liste">${dyn.liste}</div>`;
}

/**
 * Explication du bloc, ouverte par le « ? » (demandée par Melchior le 2026-12-20 : « c'est compliqué »).
 * Les chiffres viennent des constantes : changer FATIGUE ou DEMI_VIE_MUSCLES change le texte.
 */
function aideMuscles() {
  const dv = (g) => DEMI_VIE_MUSCLES[g] + " h";
  return `<div class="muscles-aide">
    <p><b>Ce que ça montre.</b> Une estimation de la fatigue de chaque muscle, d'après les séances de ces 14 derniers jours. À croiser avec ce que l'élève ressent.</p>
    <p><b>Ce qui fatigue.</b> Chaque exo fatigue ses muscles : plus il y a de séries faites et plus le RPE est haut, plus ça compte (RPE 4 ou moins : presque rien, échec : un peu plus). Un muscle secondaire compte à moitié. Matchs, courses et autres sports comptent aussi, selon leur durée et leur RPE.</p>
    <p><b>La récupération.</b> La fatigue baisse de moitié en ${dv("biceps")} pour les bras, épaules et abdos, ${dv("pectoraux")} pour les pecs, le dos et les trapèzes, ${dv("quadriceps")} pour les jambes et les lombaires. Un exo nouveau pour l'élève (pas fait depuis 3 semaines) récupère 1,5 fois plus lentement : courbatures.</p>
    <p><b>Le score</b>, de 0 à 1 : <span class="aide-etat" style="background:#3b3f47">prêt</span> sous ${virgule(FATIGUE.pret, 2)}, <span class="aide-etat" style="background:#8a4a28">récupère</span> jusqu'à ${virgule(FATIGUE.fatigue, 1)}, <span class="aide-etat" style="background:#f07a26;color:#17213a">fatigué</span> au-dessus.</p>
    <p><b>Toucher un muscle</b> (sur le corps ou dans la liste) : son détail en bas, séance par séance.</p>
    <p><b>Les kilos soulevés</b> (séries × reps × charge) sont là pour information, ils ne changent pas le score. « /côté » et « /main » comptent double. « + barre » ajoute 20 kg (barre olympique). Le poids du corps ne compte pas.</p>
    <p><b>Le curseur « Voir dans »</b> avance le temps, jusqu'à ${COURBE_HEURES / 24} jours, comme si l'élève ne faisait plus rien : pour voir quand il sera prêt. La courbe au-dessus suit le muscle choisi.</p>
    <p><b>Pas comptés :</b> les exos verts de la feuille (échauffement, mobilité), les exos sans muscles dans le glossaire (colonne E) et ceux sans RPE.</p>
  </div>`;
}

/** Après chaque rendu de la fiche : peint les deux vues (rien si les images ne sont pas encore là). */
function brancherCorps() {
  const e = etat.vue === "coachFiche" && coachEleve(etat.coachEleve);
  const cf = document.getElementById("corps-face"), cd = document.getElementById("corps-dos");
  if (!e || !e.muscles || !CORPS.vues || !cf || !cd) return;
  const res = fatigueMuscles(e.muscles, Date.now() + (etat.musclesHeures || 0) * 3600000);
  const etats = {};
  MUSCLES.forEach((g, i) => { etats[i + 1] = res[g].etat; });
  const { etiq, traits } = etiquettesCorps(res, etat.muscleSel, cf.getBoundingClientRect().width);
  dessinerVue(cf, CORPS.vues.face, etats, etat.muscleSel, traits.face);
  dessinerVue(cd, CORPS.vues.dos, etats, etat.muscleSel, traits.dos);
  const el = document.getElementById("corps-etiq");
  if (el) el.innerHTML = etiq.join("");
  const ch = document.querySelector(".corps-charge");
  if (ch) ch.remove();
}

/** Curseur ou muscle choisi : seulement la liste et le corps, pour ne pas lâcher le curseur pendant qu'on le tire. */
function majMuscles() {
  const e = coachEleve(etat.coachEleve);
  const l = document.getElementById("muscles-liste");
  if (!e || !e.muscles || !l) return;
  l.innerHTML = musclesDynamique(e).liste;
  const h = etat.musclesHeures || 0;
  const dans = document.getElementById("muscles-dans"), quand = document.getElementById("muscles-quand");
  if (dans) dans.textContent = h ? "+ " + dureeCourte(h) + " (" + quandMuscle(Date.now() + h * 3600000) + ")" : "maintenant";
  if (quand) quand.textContent = h ? "+ " + dureeCourte(h) : "maintenant";
  const courbe = document.getElementById("muscles-courbe");
  if (courbe) courbe.innerHTML = courbeMuscle(e);
  brancherCorps();
}

document.addEventListener("input", (ev) => {
  if (ev.target.dataset && ev.target.dataset.in === "muscles-heures") { etat.musclesHeures = Number(ev.target.value); majMuscles(); }
});
document.addEventListener("click", (ev) => {
  const c = ev.target.closest && ev.target.closest("canvas[data-vue]");
  if (!c || !CORPS.vues) return;
  const r = c.getBoundingClientRect();
  const g = groupeSous(CORPS.vues[c.dataset.vue], (ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height);
  if (g) { etat.muscleSel = g; majMuscles(); }
});
