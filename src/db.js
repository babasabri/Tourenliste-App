import { offenBetrag, offenFelder, felderAusZeilen, feldVergleich, fehlendeFelder } from "./gutschriftLogik";
import { supabase } from "./supabaseClient";

// ============================================================================
// Datenschicht: übersetzt zwischen den camelCase-Feldnamen, die die App intern
// benutzt (unverändert seit dem Prototyp), und den snake_case-Spalten in
// Supabase/Postgres. Die UI-Komponente (App.jsx) merkt davon nichts - sie
// ruft weiterhin z. B. persistTours(neueListe) auf; nur WIE das gespeichert
// wird, hat sich geändert (echte Datenbank-Zeilen statt ein JSON-Block).
//
// Jede sync*-Funktion vergleicht die gewünschte neue Liste mit der zuletzt
// bekannten Liste (aus dem React-State) und schreibt nur das, was sich
// geändert hat (insert/update/delete), statt alles neu zu schreiben. Danach
// wird die betroffene Tabelle frisch aus Supabase gelesen, damit der
// React-State immer dem tatsächlichen Datenbankstand entspricht (wichtig,
// sobald mehrere Kollegen gleichzeitig an der App arbeiten).
// ============================================================================

function emptyToNull(v) {
  return v === "" || v === undefined ? null : v;
}
// Für Spalten, die in der DB als NOT NULL mit Standardwert 0 definiert sind
// (fracht, fd, adr, multistop, wartezeit, maut, diesel). Ein explizites
// null würde den Spalten-Default umgehen und die NOT-NULL-Constraint
// verletzen ("Speichern fehlgeschlagen") - daher hier 0 statt null.
function emptyToZero(v) {
  return v === "" || v === undefined || v === null ? 0 : v;
}
function nullToEmpty(v) {
  return v === null || v === undefined ? "" : v;
}
function timeToEmpty(v) {
  if (v === null || v === undefined) return "";
  return String(v).slice(0, 5); // "08:00:00" -> "08:00"
}

// ---------------------------------------------------------------- Touren --
const tourToDb = (t) => ({
  id: t.id,
  datum: emptyToNull(t.datum),
  lkw: emptyToNull(t.lkw),
  fahrer: emptyToNull(t.fahrer),
  auftrags_nr: emptyToNull(t.auftragsNr),
  container_nr: emptyToNull(t.containerNr),
  kunde: emptyToNull(t.kunde),
  plz: emptyToNull(t.plz),
  ort: emptyToNull(t.ort),
  ankunft: emptyToNull(t.ankunft),
  abfahrt: emptyToNull(t.abfahrt),
  km: emptyToNull(t.km),
  fracht: emptyToZero(t.fracht),
  fd: emptyToZero(t.fd),
  adr: emptyToZero(t.adr),
  multistop: emptyToZero(t.multistop),
  wartezeit: emptyToZero(t.wartezeit),
  maut: emptyToZero(t.maut),
  diesel: emptyToZero(t.diesel),
  bemerkungen: t.bemerkungen || "",
  status: emptyToNull(t.status),
  anderer_auftraggeber: !!t.andererAuftraggeber,
});

const tourFromDb = (r) => ({
  id: r.id,
  datum: nullToEmpty(r.datum),
  lkw: nullToEmpty(r.lkw),
  fahrer: nullToEmpty(r.fahrer),
  auftragsNr: nullToEmpty(r.auftrags_nr),
  containerNr: nullToEmpty(r.container_nr),
  kunde: nullToEmpty(r.kunde),
  plz: nullToEmpty(r.plz),
  ort: nullToEmpty(r.ort),
  ankunft: timeToEmpty(r.ankunft),
  abfahrt: timeToEmpty(r.abfahrt),
  km: nullToEmpty(r.km),
  fracht: nullToEmpty(r.fracht),
  fd: nullToEmpty(r.fd),
  adr: nullToEmpty(r.adr),
  multistop: nullToEmpty(r.multistop),
  wartezeit: nullToEmpty(r.wartezeit),
  maut: nullToEmpty(r.maut),
  diesel: nullToEmpty(r.diesel),
  bemerkungen: nullToEmpty(r.bemerkungen),
  status: nullToEmpty(r.status),
  andererAuftraggeber: !!r.anderer_auftraggeber,
  // Werden nur vom Gutschriften-Abgleich automatisch gesetzt (siehe
  // gutschrift_apply_import) - hier rein lesend für die Anzeige, es gibt
  // bewusst kein Formularfeld dafür. tourToDb() sendet diese Felder nicht
  // mit, daher bleiben sie beim normalen Bearbeiten/Speichern einer Tour
  // unangetastet (Supabase upsert() ändert nur mitgeschickte Spalten).
  gutschriftNr: nullToEmpty(r.gutschrift_nr),
  gutschriftDatum: nullToEmpty(r.gutschrift_datum),
  // Teilgutschriften: bereits gutgeschriebener Betrag + offene Kostenarten
  // (nur bei Status "Teilabgerechnet" relevant, ebenfalls nur lesend).
  betragGutgeschrieben: r.betrag_gutgeschrieben === null || r.betrag_gutgeschrieben === undefined ? null : Number(r.betrag_gutgeschrieben),
  offenFelder: r.offen_felder || null,
});

// Supabase/PostgREST liefert pro Anfrage standardmäßig maximal 1000 Zeilen
// zurück. Bei über 1000 Touren muss daher seitenweise nachgeladen werden,
// bis eine Seite weniger als PAGE_SIZE Zeilen enthält (= letzte Seite).
// Die Sortierung braucht zusätzlich "id" als Tiebreaker, weil viele Touren
// dasselbe Datum haben - sonst wäre die Reihenfolge zwischen Seiten nicht
// stabil und einzelne Zeilen könnten doppelt auftauchen oder fehlen.
const PAGE_SIZE = 1000;

export async function fetchTours() {
  let allRows = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("tours")
      .select("*")
      .order("datum", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    allRows = allRows.concat(data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return allRows.map(tourFromDb);
}

// Vergleicht `next` (gewünschter Zielzustand) gegen `prev` (aktueller
// React-State) anhand der id und schreibt nur die Differenz.
export async function syncTours(prev, next) {
  const prevIds = new Set(prev.map((t) => t.id));
  const nextIds = new Set(next.map((t) => t.id));

  const toDelete = prev.filter((t) => !nextIds.has(t.id)).map((t) => t.id);
  const toUpsert = next.filter((t) => {
    const old = prev.find((p) => p.id === t.id);
    return !old || JSON.stringify(old) !== JSON.stringify(t);
  });

  if (toDelete.length > 0) {
    const { error } = await supabase.from("tours").delete().in("id", toDelete);
    if (error) throw error;
  }
  if (toUpsert.length > 0) {
    const { error } = await supabase.from("tours").upsert(toUpsert.map(tourToDb));
    if (error) throw error;
  }
  return fetchTours();
}

// Effizienter Bulk-Insert für den Import (viele neue Touren auf einmal).
export async function insertTours(newTours) {
  if (newTours.length === 0) return fetchTours();
  const { error } = await supabase.from("tours").insert(newTours.map(tourToDb));
  if (error) throw error;
  return fetchTours();
}

// ---------------------------------------------------------------- Fuhrpark --
const fleetToDb = (f) => ({
  plate: f.plate,
  driver: emptyToNull(f.driver) || "",
  start_km: emptyToNull(f.startKm),
  start_km_datum: emptyToNull(f.startKmDatum),
  note: f.note || "",
  start_km_history: f.startKmHistory || [],
  einsatz_von: emptyToNull(f.einsatzVon),
  einsatz_bis: emptyToNull(f.einsatzBis),
});

const fleetFromDb = (r) => ({
  plate: r.plate,
  driver: nullToEmpty(r.driver),
  startKm: nullToEmpty(r.start_km),
  startKmDatum: nullToEmpty(r.start_km_datum),
  note: nullToEmpty(r.note),
  startKmHistory: r.start_km_history || [],
  // Einsatzzeitraum (optional): steuert, in welchen Wochen/an welchen Tagen der LKW
  // in Einsatzplan, Wochen-Kontrolle und Neue Tour erscheint (z. B. Miet-LKW)
  einsatzVon: nullToEmpty(r.einsatz_von),
  einsatzBis: nullToEmpty(r.einsatz_bis),
});

export async function fetchFleet() {
  const { data, error } = await supabase.from("fleet").select("*").order("plate");
  if (error) throw error;
  return data.map(fleetFromDb);
}

export async function seedFleet(seedRows) {
  const { error } = await supabase.from("fleet").insert(seedRows.map(fleetToDb));
  if (error) throw error;
  return fetchFleet();
}

export async function syncFleet(prev, next) {
  const nextPlates = new Set(next.map((f) => f.plate));
  const toDelete = prev.filter((f) => !nextPlates.has(f.plate)).map((f) => f.plate);
  const toUpsert = next.filter((f) => {
    const old = prev.find((p) => p.plate === f.plate);
    return !old || JSON.stringify(old) !== JSON.stringify(f);
  });

  if (toDelete.length > 0) {
    const { error } = await supabase.from("fleet").delete().in("plate", toDelete);
    if (error) throw error;
  }
  if (toUpsert.length > 0) {
    const { error } = await supabase.from("fleet").upsert(toUpsert.map(fleetToDb));
    if (error) throw error;
  }
  return fetchFleet();
}

// ------------------------------------------------------------------ Fahrer --
// eintritt/austritt (optional): steuern, in welchen Wochen/an welchen Tagen der
// Fahrer in den Auswahllisten erscheint (z. B. ausgeschiedene Fahrer nur rückwirkend)
const driverFromDb = (r) => ({ id: r.id, name: r.name, eintritt: r.eintritt || "", austritt: r.austritt || "" });

export async function updateDriver(id, patch) {
  const p = {};
  if (patch.eintritt !== undefined) p.eintritt = patch.eintritt || null;
  if (patch.austritt !== undefined) p.austritt = patch.austritt || null;
  const { error } = await supabase.from("drivers").update(p).eq("id", id);
  if (error) throw error;
}

export async function fetchDrivers() {
  const { data, error } = await supabase.from("drivers").select("*").order("name");
  if (error) throw error;
  return data.map(driverFromDb);
}

export async function seedDrivers(names) {
  const { error } = await supabase.from("drivers").insert(names.map((name) => ({ name })));
  if (error) throw error;
  return fetchDrivers();
}

export async function syncDrivers(prev, next) {
  const nextIds = new Set(next.map((d) => d.id));
  const toDelete = prev.filter((d) => !nextIds.has(d.id)).map((d) => d.id);
  const toInsert = next.filter((d) => !prev.some((p) => p.id === d.id));

  if (toDelete.length > 0) {
    const { error } = await supabase.from("drivers").delete().in("id", toDelete);
    if (error) throw error;
  }
  if (toInsert.length > 0) {
    const { error } = await supabase.from("drivers").insert(toInsert.map((d) => ({ id: d.id, name: d.name })));
    if (error) throw error;
  }
  return fetchDrivers();
}

// ---------------------------------------------------------------- Kunden --
// Nur lesend: die customers-Tabelle wird aktuell über SQL gepflegt (Anlage +
// Bereinigung von Dubletten/Tippfehlern), die App nutzt sie ausschließlich als
// Vorschlagsliste fürs Autocomplete im Kunde-Feld (siehe CustomerAutocomplete
// in App.jsx). default_maut ist ein Erfahrungswert (Durchschnitt bisheriger
// Touren) zum Vorausfüllen, kein Pflichtwert - der Nutzer kann ihn jederzeit
// überschreiben.
const customerFromDb = (r) => ({
  id: r.id,
  name: r.name,
  plz: nullToEmpty(r.plz),
  ort: nullToEmpty(r.ort),
  defaultMaut: r.default_maut === null || r.default_maut === undefined ? "" : r.default_maut,
});

export async function fetchCustomers() {
  const { data, error } = await supabase.from("customers").select("*").order("name");
  if (error) throw error;
  return data.map(customerFromDb);
}

// ------------------------------------------------------------ Ladestellen --
// Eine Ladestelle = Kunde + Ort (Groß-/Kleinschreibung egal). Sie speichert die
// Maut, die bei einer neuen Tour dieser Ladestelle vorgeschlagen wird. Die
// Umsätze werden nicht gespeichert, sondern in der App aus den Touren berechnet.
const ladestelleFromDb = (r) => ({
  id: r.id,
  kunde: r.kunde,
  plz: nullToEmpty(r.plz),
  ort: r.ort,
  maut: r.maut === null || r.maut === undefined ? "" : Number(r.maut),
  notiz: nullToEmpty(r.notiz),
});

export async function fetchLadestellen() {
  const { data, error } = await supabase.from("ladestellen").select("*").order("kunde").order("ort");
  if (error) throw error;
  return data.map(ladestelleFromDb);
}

// Legt eine Ladestelle an; gibt es Kunde + Ort schon (Unique-Index), wird
// still nichts getan.
export async function ladestelleAnlegen(r) {
  const { error } = await supabase.from("ladestellen").insert({
    kunde: String(r.kunde).trim(),
    plz: emptyToNull(r.plz === undefined || r.plz === null ? "" : String(r.plz).trim()),
    ort: String(r.ort).trim(),
    maut: emptyToNull(r.maut),
    notiz: emptyToNull(r.notiz),
  });
  if (error && error.code !== "23505") throw error;
}

export async function ladestelleAendern(id, patch) {
  const row = {};
  if (patch.kunde !== undefined) row.kunde = String(patch.kunde).trim();
  if (patch.plz !== undefined) row.plz = emptyToNull(String(patch.plz).trim());
  if (patch.ort !== undefined) row.ort = String(patch.ort).trim();
  if (patch.maut !== undefined) row.maut = emptyToNull(patch.maut);
  if (patch.notiz !== undefined) row.notiz = emptyToNull(patch.notiz);
  const { error } = await supabase.from("ladestellen").update(row).eq("id", id);
  if (error) throw error;
}

export async function ladestelleLoeschen(id) {
  const { error } = await supabase.from("ladestellen").delete().eq("id", id);
  if (error) throw error;
}

// Schreibt Kunde/PLZ/Ort in den angegebenen Touren um (Umbenennen und
// Zusammenführen von Ladestellen). Arbeitet über die Tour-IDs in Blöcken.
export async function toursUmschreiben(ids, { kunde, plz, ort }) {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await supabase.from("tours")
      .update({ kunde, plz: emptyToNull(plz), ort })
      .in("id", ids.slice(i, i + 100));
    if (error) throw error;
  }
}

// --------------------------------------------------------- Frachtbrief-Import --
// Ruft die Supabase Edge Function "extract-frachtbrief" auf, die den
// hochgeladenen Frachtbrief (PDF/Foto, base64) serverseitig per Anthropic-API
// ausliest und strukturierte Tour-Felder zurückgibt (siehe supabase/functions/
// extract-frachtbrief/index.ts). Wirft bei jedem Fehler (Netzwerk, Server,
// Anthropic-API) eine Error mit einer für den Nutzer verständlichen Meldung -
// App.jsx zeigt sie direkt im "Neue Tour"-Formular an. Die zurückgegebenen
// Werte sind ein Vorschlag, kein Ersatz für die Prüfung durch den Disponenten.
// Frachtbrief, den das Büro selbst hochlädt (Tab "Frachtbrief-Eingang"):
// Datei im Bucket "frachtbriefe" unter buero/ ablegen und eine Zeile im
// Eingang anlegen - danach läuft alles wie bei Briefen aus der Fahrer-App
// (Vorschau, Tour anlegen, Verknüpfung mit der Tour).
export async function frachtbriefImBueroAblegen(file) {
  const id = crypto.randomUUID();
  const ext = ({ "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" })[file.type] || "bin";
  const d = new Date();
  const pfad = `buero/${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${id}.${ext}`;
  const up = await supabase.storage.from("frachtbriefe").upload(pfad, file, { contentType: file.type });
  if (up.error) throw new Error("Datei konnte nicht gespeichert werden.");
  const { data, error } = await supabase.from("frachtbrief_eingang").insert({
    id, quelle: "buero", fahrer: "Büro", seiten: 1, datei_pfad: pfad, datei_groesse: file.size,
    dateiname: file.name || null, auslese_status: "laeuft",
  }).select().single();
  if (error) throw new Error("Eintrag im Eingang konnte nicht angelegt werden.");
  return data;
}

export async function eingangAusleseSpeichern(id, extraktion, fehler) {
  await supabase.from("frachtbrief_eingang").update(
    fehler ? { auslese_status: "fehler", auslese_fehler: String(fehler).slice(0, 300) }
      : { extraktion, auslese_status: "fertig", auslese_fehler: null }
  ).eq("id", id);
}

export async function extractFrachtbrief(fileBase64, mediaType, knownPlates) {
  const { data, error } = await supabase.functions.invoke("extract-frachtbrief", {
    body: { fileBase64, mediaType, knownPlates: knownPlates || [] },
  });
  if (error) {
    // supabase-js liefert bei einem Fehlerstatus meist nur eine generische
    // Meldung ("Edge Function returned a non-2xx status code") - die
    // eigentliche, für den Nutzer verständliche Meldung unserer Function
    // steckt im Response-Body, den wir hier zusätzlich auszulesen versuchen.
    let message = error.message || "Frachtbrief konnte nicht ausgelesen werden.";
    try {
      const body = await error.context.json();
      if (body && body.error) message = body.error;
    } catch {
      // Antwort war kein JSON (z. B. Netzwerk-/Verbindungsfehler) - Standardmeldung behalten.
    }
    throw new Error(message);
  }
  if (data && data.error) throw new Error(data.error);
  return data.data;
}

// ------------------------------------------------------- Gutschriften-Abgleich --
// Die eigentliche PDF-Auswertung (Text-Parsing) passiert rein im Browser, s.
// gutschriftParser.js - hier geht es nur noch um den Abgleich der bereits
// ausgelesenen Positionen gegen die Datenbank sowie das (atomare) Schreiben.
//
// Abgleichs-Logik je Position (orderNr + betrag aus der PDF):
//  - Kandidaten = alle Touren mit genau dieser auftrags_nr, die NICHT bereits
//    "Abgerechnet" sind (eine Auftragsnummer kann laut Nutzer-Angabe mehrfach
//    vorkommen - abgerechnete Touren sind dann aber keine Kandidaten mehr).
//  - 0 Kandidaten -> "nicht_gefunden"
//  - genau 1 Kandidat -> Beträge vergleichen; exakte Übereinstimmung (auf den
//    Cent) -> "abgerechnet", sonst "differenz" (Tour bleibt trotzdem
//    verknüpft, damit man im Prüf-Screen direkt sieht, welche Tour gemeint
//    ist und wie groß die Abweichung ist).
//  - >1 Kandidaten -> "mehrdeutig" (keine automatische Entscheidung, da nicht
//    zuverlässig unterscheidbar - siehe Nutzer-Rückmeldung dazu).
//  - Bei Touren mit Status "Teilabgerechnet" zählt nur der noch offene Betrag
//    (z. B. die fehlende FD aus einer früheren Teilgutschrift).
const tourSumme = (t) => offenBetrag(t);

export async function matchGutschriftPositionen(positionen) {
  const orderNrs = [...new Set(positionen.map((p) => p.orderNr).filter(Boolean))];
  if (orderNrs.length === 0) return [];

  const { data, error } = await supabase
    .from("tours")
    .select("id, datum, lkw, kunde, auftrags_nr, status, fracht, fd, adr, multistop, wartezeit, maut, diesel, betrag_gutgeschrieben, offen_felder")
    .in("auftrags_nr", orderNrs)
    .neq("status", "Abgerechnet");
  if (error) throw error;

  const byOrderNr = new Map();
  for (const row of data) {
    const list = byOrderNr.get(row.auftrags_nr) || [];
    list.push(row);
    byOrderNr.set(row.auftrags_nr, list);
  }

  return positionen.map((p) => {
    const kandidaten = byOrderNr.get(p.orderNr) || [];
    if (kandidaten.length === 0) {
      return { ...p, status: "nicht_gefunden", tourId: null, betragTour: null, differenz: null, kandidatenAnzahl: 0, kandidaten: [] };
    }
    if (kandidaten.length > 1) {
      return {
        ...p, status: "mehrdeutig", tourId: null, betragTour: null, differenz: null,
        kandidatenAnzahl: kandidaten.length,
        kandidaten: kandidaten.map((t) => ({ id: t.id, datum: t.datum, lkw: t.lkw, kunde: t.kunde, betrag: tourSumme(t) })),
      };
    }
    const tour = kandidaten[0];
    const betragTour = tourSumme(tour);
    const differenz = Math.round((p.betrag - betragTour) * 100) / 100;
    const status = Math.abs(differenz) <= 0.01 ? "abgerechnet" : "differenz";
    // Welche Kostenarten fehlen laut Gutschrift? (Hinweis in der Vorschau)
    const fehlend = status === "differenz" && differenz < 0
      ? fehlendeFelder(feldVergleich(offenFelder(tour), felderAusZeilen(p.zeilen)), -differenz)
      : null;
    return {
      ...p, status, tourId: tour.id, betragTour, differenz, kandidatenAnzahl: 1, fehlend,
      kandidaten: [{ id: tour.id, datum: tour.datum, lkw: tour.lkw, kunde: tour.kunde, betrag: betragTour }],
    };
  });
}

// Schreibt den geprüften Import inkl. aller Positionen atomar über die
// Postgres-Funktion gutschrift_apply_import (siehe Migration) und setzt dabei
// serverseitig auch gleich den Status/die Gutschrift-Nr. der betroffenen
// Touren. Gibt die frisch geladene Tourenliste zurück (wie syncTours/
// insertTours), damit der aufrufende Code direkt setTours(...) aufrufen kann.
export async function applyGutschriftImport(meta, positionen) {
  const { error } = await supabase.rpc("gutschrift_apply_import", {
    p_dateiname: meta.dateiname || null,
    p_beleg_nr: meta.belegNr || null,
    p_rg_datum: meta.rgDatum || null,
    p_hochgeladen_von: meta.hochgeladenVon || null,
    p_dokument_summe: meta.dokumentSumme ?? null,
    p_positionen: positionen.map((p) => ({
      orderNr: p.orderNr,
      kunde: p.kunde,
      betrag: p.betrag,
      zeilen: p.zeilen,
      gestellungsdatum: p.gestellungsdatum || "",
      tourId: p.tourId || "",
      // Manuelle Zuweisung (auch mehrere Touren, z. B. gleiche Auftrags-Nr.
      // als eine Position abgerechnet) - siehe Zuweisungs-Dialog.
      tourIds: p.tourIds && p.tourIds.length ? p.tourIds : (p.tourId ? [p.tourId] : []),
      manuell: !!p.manuell,
      // Buchung je Tour: [{ tourId, betrag (gutgeschrieben), betragTour,
      // teil, offenFelder }]. Automatisch exakt abgeglichene Positionen
      // bekommen hier die Standard-Zuordnung (ganze Position auf die Tour).
      zuordnung: p.zuordnung && p.zuordnung.length ? p.zuordnung
        : (p.status === "abgerechnet" && p.tourId
          ? [{ tourId: p.tourId, betrag: p.betrag, betragTour: p.betragTour, teil: false }]
          : []),
      betragTour: p.betragTour === null || p.betragTour === undefined ? "" : p.betragTour,
      differenz: p.differenz === null || p.differenz === undefined ? "" : p.differenz,
      kandidatenAnzahl: p.kandidatenAnzahl || 0,
      status: p.status,
    })),
  });
  if (error) {
    if (error.code === "23505") throw new Error(`Gutschrift ${meta.belegNr || ""} wurde bereits übernommen - doppeltes Buchen ist nicht möglich.`);
    throw error;
  }
  return fetchTours();
}

// Offene Prüf-Positionen (Differenz/mehrdeutig/nicht gefunden, noch nicht als
// erledigt markiert) über alle Imports hinweg - für die laufende Prüfliste,
// unabhängig vom zuletzt hochgeladenen Import.
export async function fetchOffeneGutschriftPositionen() {
  const { data, error } = await supabase
    .from("gutschrift_positionen")
    .select("*, gutschrift_imports(beleg_nr, rg_datum, dateiname, created_at, nacherfassung)")
    .neq("status", "abgerechnet")
    .eq("erledigt", false)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}

export async function fetchGutschriftImports() {
  const { data, error } = await supabase
    .from("gutschrift_imports")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}

// Weist eine Prüflisten-Position nachträglich einer oder mehreren Touren zu:
// Touren -> "Abgerechnet" + Gutschrift-Nr./-Datum des Imports, Position ->
// abgerechnet + erledigt (atomar über RPC gutschrift_position_zuweisen).
export async function zuweisenGutschriftPosition(positionId, zuordnung) {
  const { error } = await supabase.rpc("gutschrift_position_zuweisen", {
    p_position_id: positionId,
    p_zuordnung: zuordnung,
  });
  if (error) throw error;
  const [touren, review] = await Promise.all([fetchTours(), fetchOffeneGutschriftPositionen()]);
  return { touren, review };
}

// Verknüpft eine Prüflisten-Position nur mit Tour(en), ohne abzurechnen - die
// Position bleibt als Differenz zur Kontrolle in der Prüfliste.
export async function verknuepfenGutschriftPosition(positionId, tourIds) {
  const { error } = await supabase.rpc("gutschrift_position_verknuepfen", {
    p_position_id: positionId,
    p_tour_ids: tourIds,
  });
  if (error) throw error;
  return fetchOffeneGutschriftPositionen();
}

// Nimmt eine Gutschrift-Buchung zurück (RPC gutschrift_buchung_rueckgaengig).
export async function rueckgaengigGutschriftBuchung(buchungId) {
  const { error } = await supabase.rpc("gutschrift_buchung_rueckgaengig", { p_buchung_id: buchungId });
  if (error) throw error;
  const [touren, review] = await Promise.all([fetchTours(), fetchOffeneGutschriftPositionen()]);
  return { touren, review };
}

// Alle Gutschriften (auch Teilgutschriften) einer Tour, älteste zuerst.
export async function fetchTourGutschriften(tourId) {
  const { data, error } = await supabase
    .from("tour_gutschriften")
    .select("*")
    .eq("tour_id", tourId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

export async function markGutschriftPositionErledigt(id, notiz) {
  const { error } = await supabase
    .from("gutschrift_positionen")
    .update({ erledigt: true, erledigt_notiz: notiz || null, erledigt_am: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
  return fetchOffeneGutschriftPositionen();
}

// -------------------------------------------------------------- Einsatzplan --
const einsatzToDb = (e) => ({
  jahr: e.jahr,
  kw: e.kw,
  lkw: e.lkw,
  fahrer: e.fahrer || "",
  status: e.status || "Aktiv",
  end_km: emptyToNull(e.endKm),
});

const einsatzFromDb = (r) => ({
  jahr: r.jahr,
  kw: r.kw,
  lkw: r.lkw,
  fahrer: nullToEmpty(r.fahrer),
  status: r.status || "Aktiv",
  endKm: nullToEmpty(r.end_km),
});

export async function fetchEinsatzplan() {
  const { data, error } = await supabase.from("einsatzplan").select("*");
  if (error) throw error;
  return data.map(einsatzFromDb);
}

// Einsatzplan-Zeilen haben keine eigene id im React-State (sie werden über
// jahr+kw+lkw identifiziert - passend zum unique-Constraint in der DB), daher
// reicht hier ein einfacher upsert auf diesen Schlüssel.
export async function syncEinsatzplan(next) {
  if (next.length > 0) {
    const { error } = await supabase
      .from("einsatzplan")
      .upsert(next.map(einsatzToDb), { onConflict: "jahr,kw,lkw" });
    if (error) throw error;
  }
  return fetchEinsatzplan();
}

// ------------------------------------------------------ routecontrol-Abgleich --
// Ruft die Supabase Edge Function "routecontrol-sync" auf: sie meldet sich mit
// den als Secret hinterlegten routecontrol-Zugangsdaten an, holt die Tacho-
// stände (CAN-Bus) aus dem Routenbericht und schreibt sie als Ende-KM in den
// Einsatzplan. Läuft zusätzlich automatisch jeden Abend um 23:59 Uhr (pg_cron).
// Mit jahr/kw nur diese Woche, ohne: aktuelle Woche + Vorwoche.
export async function syncRoutecontrolKm(jahr, kw) {
  const { data, error } = await supabase.functions.invoke("routecontrol-sync", {
    body: jahr && kw ? { jahr, kw } : {},
  });
  if (error) {
    let message = error.message || "KM-Stände konnten nicht abgerufen werden.";
    try {
      const body = await error.context.json();
      if (body && (body.fehler || body.error)) message = body.fehler || body.error;
    } catch {
      // keine JSON-Antwort - Standardmeldung behalten.
    }
    throw new Error(message);
  }
  if (data && data.ok === false) throw new Error(data.fehler || "KM-Stände konnten nicht abgerufen werden.");
  return data;
}

// Letzter Abgleich (manuell oder Zeitplan) für die Anzeige im Einsatzplan.
export async function fetchLastRoutecontrolSync() {
  const { data, error } = await supabase
    .from("routecontrol_sync_log")
    .select("created_at, ok, fehler, ausloeser")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// ------------------------------------------------------------ Diesel-Index --
// createdAt wird für die automatische Diesel-Berechnung in App.jsx gebraucht:
// bei mehreren Einträgen für denselben Monat zählt der zuletzt erfasste.
const dieselFromDb = (r) => ({ id: r.id, jahr: r.jahr, monat: r.monat, betrag: r.betrag, createdAt: r.created_at });

export async function fetchDieselIndex() {
  const { data, error } = await supabase.from("diesel_index").select("*");
  if (error) throw error;
  return data.map(dieselFromDb);
}

// Diesel-Index wird laut Vorgabe nie überschrieben: syncDieselIndex fügt nur
// neue Einträge hinzu bzw. löscht genau die, die der Nutzer explizit bestätigt
// entfernt hat - nie ein "Update" eines bestehenden Werts.
export async function syncDieselIndex(prev, next) {
  const nextIds = new Set(next.map((d) => d.id));
  const toDelete = prev.filter((d) => !nextIds.has(d.id)).map((d) => d.id);
  const toInsert = next.filter((d) => !prev.some((p) => p.id === d.id));

  if (toDelete.length > 0) {
    const { error } = await supabase.from("diesel_index").delete().in("id", toDelete);
    if (error) throw error;
  }
  if (toInsert.length > 0) {
    const { error } = await supabase
      .from("diesel_index")
      .insert(toInsert.map((d) => ({ id: d.id, jahr: d.jahr, monat: d.monat, betrag: d.betrag })));
    if (error) throw error;
  }
  return fetchDieselIndex();
}
