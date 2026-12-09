# PDL-Lotse – Live-Stellensuche für Pflegedienstleitungen

Landingpage mit Lead-Formular. Sobald eine PDL Wunschort, Wünsche und **Telefonnummer** eingetragen hat, wird live gesucht. Die passendste Stelle steht sofort oben, danach die nächstbeste, alle sortiert.

## So funktioniert die Suche

1. **Lead speichern**: Jede Anfrage landet in `data/leads.jsonl` (eine Zeile pro Lead) und optional per Webhook in Ihrem CRM.
2. **Stellen holen**:
   - Jobbörse der Bundesagentur für Arbeit (ohne Schlüssel). Personalvermittler und Zeitarbeit werden ausgeschlossen.
   - Optional Adzuna (bündelt weitere Jobbörsen).
3. **Nur echte PDL-Stellen**: Stellvertretungen, Wohnbereichsleitungen, Trainee- und QM-Stellen fliegen raus, doppelte Anzeigen werden zusammengefasst.
4. **Anzeigentexte lesen**: Jede Anzeige wird auf die Wünsche der PDL geprüft (Stellvertretung, QM-System, digitale Doku, Weiterbildung, Dienstwagen …). Ein Gehalt, das nur im Text steht, wird ebenfalls erkannt.
5. **Google-Bewertung und Webseite** über die Google Places API (für die besten 25 Treffer, mit 7 Tagen Cache).
6. **Passung 0–100 %**:
   - 40 % erfüllte Wünsche
   - 25 % Google-Bewertung (Bayes-Mittel, viele Rezensionen zählen mehr)
   - 25 % Gehalt im Vergleich zum Wunsch
   - 10 % Entfernung
   - passende Einrichtungsart +5, klar andere −15

   Das Gewicht der Google-Bewertung steigt auf 30 %, wenn die PDL „Gute Google-Bewertungen“ wählt. Die Gewichte stehen in `lib/search.js` unter `scoreJob`.

## Starten

Node 18 oder neuer, keine Pakete nötig.

```bash
cp .env.example .env
```

```bash
node server.js
```

Danach läuft die Seite unter http://localhost:3000.

Läuft der Server hinter einem Firmen-Proxy, starten Sie ihn mit `NODE_USE_ENV_PROXY=1` (Node 22.21 oder neuer).

## Online stellen mit Render (empfohlen)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/businessschaaf-hue/pdl-lotse)

1. Bei render.com anmelden und GitHub verbinden.
2. Den Button oben klicken (oder: New → Blueprint → `pdl-lotse` wählen).
3. Render fragt nach den Schlüsseln. Leere Felder sind erlaubt, dann läuft die Suche nur mit der Arbeitsagentur.
4. „Apply“ klicken. Nach 1–2 Minuten ist die Seite unter `https://pdl-lotse.onrender.com` (oder ähnlich) erreichbar.
5. Eigene Domain: im Dienst unter Settings → Custom Domains eintragen und den angezeigten DNS-Eintrag bei Ihrem Domain-Anbieter setzen.

Die Datei `render.yaml` richtet einen Server in Frankfurt mit 1 GB dauerhaftem Speicher für `data/leads.jsonl` ein. Dafür braucht es den Tarif „Starter“. Im kostenlosen Tarif gehen gespeicherte Leads bei jedem Neustart verloren. Wer kostenlos starten will, ändert in `render.yaml` `plan: free`, entfernt den Abschnitt `disk` und trägt unbedingt `LEAD_WEBHOOK` ein.

Die Leads holen Sie im Render-Dashboard unter Shell mit `cat data/leads.jsonl`, oder bequemer über `LEAD_WEBHOOK` direkt in Ihr CRM oder eine Tabelle (z. B. Make oder Zapier → Google Sheets).

## Andere Hoster

Jeder Anbieter, der Node-Apps ausführt, z. B. Render, Railway, Fly.io, Hetzner oder ein eigener Server.

- Startbefehl: `node server.js`
- Schlüssel als Umgebungsvariablen eintragen.
- `data/` muss dauerhaft gespeichert werden, oder Sie nutzen `LEAD_WEBHOOK`.

## Schlüssel

| Variable | Wofür | Woher |
|---|---|---|
| `GOOGLE_PLACES_KEY` | Google-Bewertung, Rezensionen, Webseite | Google Cloud Console, „Places API (New)“ aktivieren. Kostenpflichtig pro Abfrage, mit monatlichem Freikontingent. |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | weitere Jobbörsen | developer.adzuna.com (kostenlos) |
| `LEAD_WEBHOOK` | Leads ans CRM schicken | z. B. Zapier, Make, HubSpot |

## Vor dem Livegang

- **Impressum und Datenschutzerklärung** ergänzen (Links in der Fußzeile). Die Datenschutzerklärung muss die Speicherung der Leads, die Weitergabe an Google und die Webhook-Ziele nennen.
- **Leads schützen**: Die Datei `data/leads.jsonl` enthält personenbezogene Daten. Nicht öffentlich ausliefern; sie liegt außerhalb von `public/`.
- **Nutzungsbedingungen prüfen**: Prüfen Sie die Bedingungen der Arbeitsagentur-Schnittstelle, von Adzuna und von Google Places. Google erlaubt zum Beispiel kein dauerhaftes Speichern von Bewertungen.
- **Missbrauchsschutz**: Höchstens 8 Suchen pro Stunde und IP-Adresse (`server.js`).
