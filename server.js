// PDL-Lotse: Webseite + Live-Stellensuche. Start: node server.js (Node 18 oder neuer, keine Pakete nötig)
const http = require("http");
const fs = require("fs");
const path = require("path");
const { findJobs } = require("./lib/search");

// .env einlesen, falls vorhanden
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, "public");
const LEADS = path.join(__dirname, "data", "leads.jsonl");
fs.mkdirSync(path.dirname(LEADS), { recursive: true });

// Schutz vor Missbrauch: höchstens 8 Suchen pro Stunde und IP
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
  list.push(now);
  hits.set(ip, list);
  return list.length > 8;
}

const send = (res, code, body, type = "application/json; charset=utf-8") => {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

function readBody(req, max = 20000) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => { data += c; if (data.length > max) { reject(new Error("too large")); req.destroy(); } });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const str = (v, n = 120) => String(v ?? "").trim().slice(0, n);

async function handleSearch(req, res) {
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  if (limited(ip)) return send(res, 429, { fehler: "Zu viele Suchen in kurzer Zeit. Bitte versuchen Sie es später noch einmal." });
  let b;
  try { b = JSON.parse(await readBody(req)); } catch { return send(res, 400, { fehler: "Ungültige Anfrage." }); }

  const lead = {
    zeitpunkt: new Date().toISOString(),
    ort: str(b.ort, 80), umkreis: parseInt(b.umkreis, 10) || 25, bereich: str(b.bereich, 30), wechsel: str(b.wechsel, 60),
    wuensche: Array.isArray(b.wuensche) ? b.wuensche.slice(0, 20).map((w) => str(w, 60)) : [],
    gehaltswunsch: Math.min(Math.max(parseInt(b.gehaltswunsch, 10) || 5000, 2000), 15000),
    vorname: str(b.vorname, 60), nachname: str(b.nachname, 60), email: str(b.email, 120), telefon: str(b.telefon, 40),
    einwilligung: b.einwilligung === true,
  };
  if (!lead.ort) return send(res, 400, { fehler: "Bitte geben Sie Ihren Wunschort an." });
  if (!/^[+0-9][0-9 ()/-]{5,}$/.test(lead.telefon)) return send(res, 400, { fehler: "Bitte geben Sie eine gültige Telefonnummer an." });
  if (!lead.einwilligung) return send(res, 400, { fehler: "Bitte stimmen Sie der Verarbeitung Ihrer Angaben zu." });

  // Lead speichern, bevor gesucht wird
  fs.appendFileSync(LEADS, JSON.stringify({ ...lead, ip }) + "\n");
  if (process.env.LEAD_WEBHOOK) {
    fetch(process.env.LEAD_WEBHOOK, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(lead) })
      .catch((e) => console.error("Lead-Webhook:", e.message));
  }

  try {
    const result = await findJobs(lead);
    send(res, 200, result);
  } catch (e) {
    console.error(e);
    send(res, 502, { fehler: "Die Stellensuche ist gerade nicht erreichbar. Bitte versuchen Sie es gleich noch einmal." });
  }
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/search" && req.method === "POST") return handleSearch(req, res);
  if (req.method !== "GET") return send(res, 405, { fehler: "Nicht erlaubt" });
  const file = path.normalize(path.join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 403, "Forbidden", "text/plain");
  fs.readFile(file, (err, buf) => err ? send(res, 404, "Nicht gefunden", "text/plain; charset=utf-8") : send(res, 200, buf, TYPES[path.extname(file)] || "application/octet-stream"));
}).listen(PORT, () => console.log(`PDL-Lotse läuft auf http://localhost:${PORT}`));
