// Sucht PDL-Stellen, reichert sie mit Google-Bewertung, Gehalt und Webseite an und sortiert nach Passung.
// Quellen: Jobbörse der Bundesagentur für Arbeit (ohne Schlüssel), optional Adzuna und Google Places.

const BA_BASE = "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service";
const BA_HEADERS = { "X-API-Key": "jobboerse-jobsuche", Accept: "application/json" };

// Wünsche aus dem Formular -> Suchmuster im Anzeigentext
const WISH_PATTERNS = {
  "Geregelte Stellvertretung": /stellvertret/i,
  "Ausreichend Personal": /personalschl[üu]ssel|personalausstattung|stabile[sn]? team|gut besetzt|ausreichend personal/i,
  "Klare Zuständigkeiten": /klare[n]? (strukturen|zust[äa]ndigkeit|verantwortlichkeit|aufgabenverteilung)|klar definiert/i,
  "Echter Entscheidungsspielraum": /entscheidungs(spielraum|freiheit|kompetenz|befugnis)|gestaltungs(spielraum|freiheit|m[öo]glichkeit)|eigenverantwort/i,
  "Funktionierendes QM-System": /qualit[äa]tsmanagement|\bqm\b|qm-|qualit[äa]tsbeauftragt|\bqmb\b/i,
  "Digitale Dokumentation": /digital|elektronische[rn]? (pflege)?dokumentation|tablet|software|edv-gest[üu]tzt/i,
  "Rückhalt der Geschäftsführung": /unterst[üu]tzung durch (die |unsere )?(gesch[äa]ftsf[üu]hrung|regionalleitung|einrichtungsleitung)|r[üu]ckhalt|regionalleitung|kurze entscheidungswege/i,
  "Budget für Weiterbildung": /fort- und weiterbildung|weiterbildung|fortbildung|qualifizierung/i,
  "Keine Pflege-Einsätze nebenbei": /freigestellt|freistellung|ohne (eigene )?pflegerische|keine (pflege)?eins[äa]tze/i,
  "Dienstwagen": /dienstwagen|firmenwagen|dienstfahrzeug|dienst-pkw/i,
  "Teilzeit möglich": /teilzeit/i,
};

const TYPE_PATTERNS = {
  Ambulant: /ambulant|pflegedienst\b|sozialstation|h[äa]uslich/i,
  "Stationär": /station[äa]r|pflegeheim|seniorenheim|seniorenzentrum|altenheim|wohnpark|residenz|pflegezentrum|seniorenresidenz|wohnstift/i,
  Tagespflege: /tagespflege|teilstation[äa]r/i,
  Intensivpflege: /intensiv|beatmung|au[ßs]erklinisch/i,
};

// Nur echte PDL-Stellen: keine Stellvertretung, Wohnbereichs- oder QM-Stellen
const PDL_TITLE = /pflegedienstleit|\bpdl\b|leitung (des |eines )?(ambulanten )?pflegedienst|leitende pflegefachkraft/i;
const NOT_PDL = /trainee|stellv|stv\.|vertretung|wohnbereich|qualit[äa]tsbeauftragt|praxisanleit|auszubild|ausbildung|studium/i;
const isPdl = (t) => PDL_TITLE.test(t) && !NOT_PDL.test(t);

function cleanUrl(u) {
  if (!u) return null;
  u = String(u).trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const x = new URL(u);
    if (/(^|\.)arbeitsagentur\.de$/i.test(x.hostname) && x.pathname.length <= 1) return null;
    if (/(^|\.)(xing|stepstone|indeed|linkedin|jobs4us|monster|jobware|stellenanzeigen|meinestadt|kimeta|pflegejobs|medi-jobs|jobbörse|jobboerse|stellenwerk|yourfirm|heyjobs|jobninja|careerjet|gigajob)\./i.test(x.hostname)) return null;
    return x.href;
  } catch { return null; }
}

// Gehalt aus dem Anzeigentext lesen, wenn die Anzeige keine Gehaltsangabe hat
function salaryFromText(text) {
  const nums = [];
  const re = /(\d{1,3}(?:[.\s]\d{3})+|\d{4,6})(?:,\d{2})?\s*(?:€|euro|eur\b)/gi;
  let m;
  while ((m = re.exec(text))) {
    const v = parseInt(m[1].replace(/[.\s]/g, ""), 10);
    const ctx = text.slice(Math.max(0, m.index - 60), m.index + 60).toLowerCase();
    if (/zuschlag|pr[äa]mie|bonus|zuschuss|urlaubsgeld|weihnacht/.test(ctx)) continue;
    if (v >= 3000 && v <= 9999) nums.push(v);
    else if (v >= 36000 && v <= 120000) nums.push(Math.round(v / 12));
  }
  if (!nums.length) return null;
  return { min: Math.min(...nums), max: Math.max(...nums), quelle: "Anzeigentext" };
}

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const norm = (s) => String(s || "").toLowerCase().replace(/gmbh|ggmbh|e\.v\.|gag|mbh|&|co\.?|kg|\(.*?\)/g, "").replace(/[^a-zäöüß0-9]+/g, " ").trim();

async function getJson(url, opts = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!r.ok) throw new Error(`${r.status} ${url.split("?")[0]}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

// Kleine Parallel-Schleife ohne Abhängigkeiten
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch { out[k] = null; } }
  }));
  return out;
}

const cache = new Map(); // einfacher Speicher-Cache für Details und Google-Treffer
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await fn();
  cache.set(key, { value, until: Date.now() + ttlMs });
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return value;
}

// ---------- Bundesagentur für Arbeit ----------
async function searchBA({ ort, umkreis }) {
  const params = new URLSearchParams({ was: "Pflegedienstleitung", wo: ort, umkreis: String(umkreis), size: "100", page: "1", angebotsart: "1", pav: "false", zeitarbeit: "false" });
  const data = await getJson(`${BA_BASE}/pc/v6/jobs?${params}`, { headers: BA_HEADERS });
  return (data.ergebnisliste || []).map((j) => {
    const loc = (j.stellenlokationen || [])[0]?.adresse || {};
    let min = j.gehaltsspanneVon, max = j.gehaltsspanneBis;
    const yearly = j.verguetungsangabe === "JAHRESGEHALT" || (min && min > 20000);
    const hourly = j.verguetungsangabe === "STUNDENLOHN" || (min && min < 200);
    if (min && yearly) min = Math.round(min / 12);
    if (max && yearly) max = Math.round(max / 12);
    if (min && hourly) min = Math.round(min * 169); // 39 Std./Woche
    if (max && hourly) max = Math.round(max * 169);
    const teilzeit = Object.keys(j).some((k) => k.startsWith("arbeitszeitTeilzeit") && j[k] === true);
    return {
      quelle: "Bundesagentur für Arbeit",
      id: j.referenznummer,
      titel: j.stellenangebotsTitel || j.hauptberuf || "Pflegedienstleitung",
      firma: j.firma || "Arbeitgeber",
      ort: loc.ort || "",
      plz: loc.plz || "",
      strasse: [loc.strasse, loc.hausnummer].filter(Boolean).join(" "),
      entfernung: typeof j.entfernung === "number" ? j.entfernung : null,
      gehalt: min || max ? { min: min || max, max: max || min, quelle: hourly ? "Stundenlohn umgerechnet" : "Anzeige" } : null,
      vollzeit: !!j.arbeitszeitVollzeit,
      teilzeit,
      unbefristet: j.vertragsdauer === "UNBEFRISTET",
      datum: j.veroeffentlichungszeitraum?.von || j.datumErsteVeroeffentlichung || null,
      anzeigeUrl: `https://www.arbeitsagentur.de/jobsuche/jobdetail/${encodeURIComponent(j.referenznummer)}`,
      text: "",
    };
  });
}

async function baDetails(job) {
  const code = Buffer.from(job.id).toString("base64");
  return cached("ba:" + job.id, 6 * 3600e3, async () => {
    const d = await getJson(`${BA_BASE}/pc/v4/jobdetails/${code}`, { headers: BA_HEADERS }, 6000);
    return { text: d.stellenangebotsBeschreibung || "", partnerUrl: cleanUrl(d.allianzpartnerUrl), teilzeit: Object.keys(d).some((k) => k.startsWith("arbeitszeitTeilzeit") && d[k] === true) };
  });
}

// ---------- Adzuna (optional: bündelt Anzeigen vieler Jobbörsen) ----------
async function searchAdzuna({ ort, umkreis }) {
  const { ADZUNA_APP_ID: id, ADZUNA_APP_KEY: key } = process.env;
  if (!id || !key) return [];
  const params = new URLSearchParams({ app_id: id, app_key: key, what: "pflegedienstleitung", where: ort, distance: String(umkreis), results_per_page: "50", "content-type": "application/json" });
  const data = await getJson(`https://api.adzuna.com/v1/api/jobs/de/search/1?${params}`);
  return (data.results || []).map((j) => ({
    quelle: "Adzuna",
    id: "adz:" + j.id,
    titel: (j.title || "Pflegedienstleitung").replace(/<[^>]+>/g, ""),
    firma: j.company?.display_name || "Arbeitgeber",
    ort: j.location?.display_name?.split(",")[0] || "",
    plz: "",
    strasse: "",
    entfernung: null,
    gehalt: j.salary_min || j.salary_max ? { min: Math.round((j.salary_min || j.salary_max) / 12), max: Math.round((j.salary_max || j.salary_min) / 12), quelle: j.salary_is_predicted === "1" ? "geschätzt" : "Anzeige" } : null,
    vollzeit: j.contract_time !== "part_time",
    teilzeit: j.contract_time === "part_time",
    unbefristet: j.contract_type === "permanent",
    datum: j.created ? j.created.slice(0, 10) : null,
    anzeigeUrl: j.redirect_url,
    text: (j.description || "").replace(/<[^>]+>/g, ""),
  }));
}

// ---------- Google Places (optional: Bewertung, Webseite) ----------
async function googlePlace(job) {
  const key = process.env.GOOGLE_PLACES_KEY;
  if (!key) return null;
  return cached("g:" + norm(job.firma) + "|" + job.plz + job.ort, 7 * 24 * 3600e3, async () => {
    const data = await getJson("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.displayName,places.rating,places.userRatingCount,places.websiteUri,places.googleMapsUri" },
      body: JSON.stringify({ textQuery: `${job.firma} ${job.strasse} ${job.plz} ${job.ort}`.replace(/\s+/g, " ").trim(), languageCode: "de", maxResultCount: 1 }),
    }, 6000);
    const p = (data.places || [])[0];
    if (!p) return null;
    return { rating: p.rating ?? null, count: p.userRatingCount ?? 0, website: p.websiteUri || null, maps: p.googleMapsUri || null, name: p.displayName?.text || null };
  });
}

// ---------- Bewertung ----------
function scoreJob(job, prefs) {
  const hay = `${job.titel} ${job.firma} ${job.text}`;
  const wishes = (prefs.wuensche || []).filter((w) => w !== "Gute Google-Bewertungen");
  const gefunden = [], offen = [];
  for (const w of wishes) {
    const ok = w === "Teilzeit möglich" ? job.teilzeit || WISH_PATTERNS[w].test(hay) : WISH_PATTERNS[w]?.test(hay);
    (ok ? gefunden : offen).push(w);
  }
  const wishScore = wishes.length ? gefunden.length / wishes.length : 0.5;

  // Google: Bayes-Mittel, damit 5,0 bei 2 Bewertungen nicht vor 4,6 bei 200 landet
  let ratingScore = 0.35;
  if (job.google?.rating) {
    const n = job.google.count || 0;
    const bayes = (job.google.rating * n + 4.0 * 10) / (n + 10);
    ratingScore = clamp((bayes - 3.0) / 2.0);
  }

  let salaryScore = 0.35;
  if (job.gehalt) {
    const wish = prefs.gehaltswunsch || 5000;
    salaryScore = clamp((job.gehalt.max - wish * 0.8) / (wish * 0.2));
    if (job.gehalt.quelle === "geschätzt") salaryScore *= 0.85;
  }

  const distScore = job.entfernung == null ? 0.6 : clamp(1 - job.entfernung / Math.max(prefs.umkreis, 1));

  const wantsRating = (prefs.wuensche || []).includes("Gute Google-Bewertungen");
  const w = { wish: 0.4, rating: wantsRating ? 0.3 : 0.25, salary: 0.25, dist: 0.1 };
  const sum = w.wish + w.rating + w.salary + w.dist;
  let score = (w.wish * wishScore + w.rating * ratingScore + w.salary * salaryScore + w.dist * distScore) / sum;

  // Bereich: passende Einrichtungsart leicht bevorzugen, klar andere abwerten
  let typ = null;
  for (const [t, re] of Object.entries(TYPE_PATTERNS)) if (re.test(`${job.titel} ${job.firma} ${job.text.slice(0, 1500)}`)) { typ = t; break; }
  if (prefs.bereich && prefs.bereich !== "Alle" && typ) score += typ === prefs.bereich ? 0.05 : -0.15;

  const tarif = /tarif|tv[öo]d|avr|tv-l|haustarif/i.test(job.text);
  return { ...job, typ, tarif, gefunden, offen, score: Math.round(clamp(score) * 100) };
}

function dedupe(jobs) {
  const seen = new Map();
  for (const j of jobs) {
    const k = norm(j.firma) + "|" + norm(j.ort) + "|" + norm(j.titel).slice(0, 30);
    if (!seen.has(k) || (j.quelle === "Bundesagentur für Arbeit" && seen.get(k).quelle !== j.quelle)) seen.set(k, j);
  }
  return [...seen.values()];
}

async function findJobs(prefs) {
  const umkreis = clamp(parseInt(prefs.umkreis, 10) || 25, 5, 200);
  const q = { ort: String(prefs.ort || "").slice(0, 80), umkreis };
  const warnungen = [];
  const [ba, adz] = await Promise.all([
    searchBA(q).catch((e) => { warnungen.push("Jobbörse der Arbeitsagentur nicht erreichbar"); console.error(e.message); return []; }),
    searchAdzuna(q).catch((e) => { warnungen.push("Adzuna nicht erreichbar"); console.error(e.message); return []; }),
  ]);
  let jobs = dedupe([...ba, ...adz]).filter((j) => isPdl(j.titel));
  const total = jobs.length;

  // Anzeigentexte für die BA-Treffer holen (für den Abgleich der Wünsche)
  const baJobs = jobs.filter((j) => j.quelle === "Bundesagentur für Arbeit").slice(0, 60);
  const det = await pool(baJobs, 8, baDetails);
  baJobs.forEach((j, i) => {
    if (!det[i]) return;
    j.text = det[i].text;
    j.partnerUrl = det[i].partnerUrl;
    j.teilzeit = j.teilzeit || det[i].teilzeit;
    if (!j.gehalt) j.gehalt = salaryFromText(j.titel + "\n" + j.text);
  });

  // Google nur für die vielversprechendsten Treffer abfragen (Kosten)
  let ranked = jobs.map((j) => scoreJob(j, { ...prefs, umkreis })).sort((a, b) => b.score - a.score);
  const top = ranked.slice(0, 25);
  const places = await pool(top, 6, googlePlace);
  top.forEach((j, i) => { j.google = places[i]; });
  ranked = top.map((j) => scoreJob(j, { ...prefs, umkreis })).sort((a, b) => b.score - a.score);

  return {
    ort: q.ort,
    umkreis,
    gesamt: total,
    googleAktiv: !!process.env.GOOGLE_PLACES_KEY,
    quellen: ["Bundesagentur für Arbeit", ...(process.env.ADZUNA_APP_ID ? ["Adzuna"] : [])],
    warnungen,
    ergebnisse: ranked.map(({ text, ...j }) => ({ ...j, webseite: j.google?.website || j.partnerUrl || null })),
  };
}

module.exports = { findJobs, scoreJob };
