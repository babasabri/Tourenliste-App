import { useState, useEffect, useMemo, useRef } from "react";
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, Cell,
} from "recharts";
import {
  LayoutDashboard, Truck, PlusCircle, Search as SearchIcon, Users,
  Fuel, X, Save, Trash2, Pencil, AlertTriangle, CalendarClock, Upload, ListChecks, RefreshCw,
  TrendingUp, MapPin, FileDown, FileText, FileSpreadsheet, FileScan, Loader2, Menu,
  Receipt, CheckCircle2, HelpCircle, Play, Inbox, Coins, Gauge, Link2, Undo2,
} from "lucide-react";
import * as db from "./db";
import { parseGutschriftPdf } from "./gutschriftParser";
import { supabase } from "./supabaseClient";
import FrachtbriefEingang from "./FrachtbriefEingang";
import GutschriftZuweisen from "./GutschriftZuweisen";
import { offenBetrag, offenFelder, formatFelder, felderAusZeilen, feldVergleich, fehlendeFelder, FELD_LABEL, r2 } from "./gutschriftLogik";
import Fuhrpark from "./Fuhrpark";
import Abwesenheiten from "./Abwesenheiten";
// Export-Bibliotheken (jsPDF, ExcelJS) sind vergleichsweise groß - werden per
// dynamic import() erst geladen, wenn der Export-Tab tatsächlich genutzt wird,
// statt das Hauptbundle für alle Nutzer aufzublähen (siehe handleExportPdf/
// handleExportExcel weiter unten).

const MARINE = "#0F2A43";
const MARINE_LIGHT = "#1B4467";
const AMBER = "#F2A63C";
const AMBER_DARK = "#8A5A10";
const BG = "#F5F6F8";
const CARD = "#FFFFFF";
const BORDER = "#E1E6EC";
const TEXT = "#16232E";
const TEXT_MUTED = "#64707C";
const DANGER = "#C4573F";
const DANGER_BG = "#FBE9E5";
const SUCCESS = "#2F8F6B";
const WARN_BG = "#FDF1DD";

const MONTHS = ["Jan","Feb","Mär","Apr","Mai","Jun","Jul","Aug","Sep","Okt","Nov","Dez"];

// Für Tabellenzellen mit fester Spaltenbreite (table-layout:fixed): lange Werte
// werden mit "…" abgeschnitten statt die Spalte zu sprengen (voller Wert steht
// im title-Tooltip).
const ellipsisCell = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };

// Liefert das lokale Datum (Jahr-Monat-Tag) als YYYY-MM-DD, OHNE über UTC zu
// gehen. d.toISOString() rechnet erst in UTC um - für Zeitzonen vor UTC (z. B.
// Deutschland, MEZ/MESZ) kippt das ein lokales Datum auf den Vortag, sobald man
// von einem lokalen Mitternachts-Zeitpunkt ausgeht (z. B. in shiftWeek). Deshalb
// hier bewusst mit den lokalen Date-Komponenten statt mit toISOString() bauen.
function pad2(n) { return String(n).padStart(2, "0"); }
function toLocalISODate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function isoWeek(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr + "T00:00:00");
  const target = new Date(d.valueOf());
  const dayNr = (d.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  const diff = target - firstThursday;
  return 1 + Math.round(diff / (7 * 24 * 3600 * 1000));
}

function isoWeekYear(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr + "T00:00:00");
  const target = new Date(d.valueOf());
  const dayNr = (d.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  return target.getFullYear();
}

// Montag der angegebenen ISO-Kalenderwoche als Date-Objekt (gleiche Rechnung
// wie in shiftWeek: der 4. Januar liegt immer in KW1 des Jahres).
function isoWeekMonday(jahr, kw) {
  const d = new Date(jahr, 0, 4);
  const dayNr = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dayNr + (kw - 1) * 7);
  return d;
}
function formatDateShort(d) {
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.`;
}

// Wandelt ein ISO-Datum (YYYY-MM-DD, wie es <input type="date"> und Supabase
// liefern) für die Anzeige in das gewünschte deutsche Format DD.MM.YYYY um.
// Die zugrunde liegenden Werte (State, Datenbank, <input type="date">) bleiben
// bewusst im ISO-Format - nur die Darstellung ändert sich.
function formatDateDMY(iso) {
  if (!iso) return "";
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  const [y, m, d] = parts;
  return `${d}.${m}.${y}`;
}

function euro(n) {
  const v = Number(n) || 0;
  return v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

function uid() {
  // Echte UUID statt kurzer Zufalls-Strings - die id-Spalten in Supabase
  // sind vom Typ uuid, das muss also zusammenpassen.
  return crypto.randomUUID();
}

const emptyForm = {
  datum: "", lkw: "", fahrer: "", auftragsNr: "", containerNr: "",
  kunde: "", plz: "", ort: "", ankunft: "", abfahrt: "", km: "",
  fracht: "", fd: "", adr: "", multistop: "", wartezeit: "", maut: "", diesel: "",
  bemerkungen: "", status: "", andererAuftraggeber: false,
};

const COSTFIELDS = ["fracht", "fd", "adr", "multistop", "wartezeit", "maut", "diesel"];
const COSTFIELD_LABELS = {
  fracht: "Fracht", fd: "FD", adr: "ADR", multistop: "Multistop",
  wartezeit: "Wartezeit", maut: "Maut", diesel: "Diesel",
};

// "Anderer Auftraggeber" (Auftrag eines anderen Kunden, nicht Contargo): erfasst
// werden nur Stammdaten, Auftrags-Nr. und Fracht. Diese Felder sind dann gesperrt
// (und werden beim Speichern geleert), Container/Zeiten/KM sind keine Pflicht mehr.
const ANDERER_GESPERRT = ["containerNr", "ankunft", "abfahrt", "km", "fd", "adr", "multistop", "wartezeit", "maut", "diesel"];
const ANDERER_NICHT_PFLICHT = ["containerNr", "ankunft", "abfahrt", "km"];
const OTHER_CLIENT_COLOR = "#1D4ED8";

// Vollständig abgerechnete Tour mit Gutschrift-Nr. ist gesperrt (auch in der
// Datenbank per Trigger tours_sperre): nicht änderbar, nicht löschbar.
// Entsperren nur durch "Zurücknehmen" der Gutschrift-Buchung.
function tourGesperrt(t) {
  return !!t && t.status === "Abgerechnet" && !!t.gutschriftNr;
}

function lockStyle(locked) {
  return locked ? { opacity: 0.5, cursor: "not-allowed", background: "#F1F3F5" } : undefined;
}

function clearLockedFields(t) {
  const out = { ...t };
  ANDERER_GESPERRT.forEach((k) => { out[k] = ""; });
  return out;
}

// Schaltet "anderer Auftraggeber" um. Beim Einschalten werden gesperrte Felder
// geleert; eine zuvor automatisch aus den KM berechnete Fracht (Contargo-Staffel)
// passt nicht zu einem fremden Auftraggeber und wird ebenfalls entfernt.
function toggleAnderer(f, checked) {
  if (!checked) return { ...f, andererAuftraggeber: false };
  const autoFracht = f.km !== "" && f.fracht !== "" && String(f.fracht) === String(calcFracht(f.km));
  return { ...clearLockedFields(f), andererAuftraggeber: true, ...(autoFracht ? { fracht: "" } : {}) };
}

// Kunde-Zelle in den Tabellen: bei anderem Auftraggeber blau + Tooltip.
function kundeCellProps(t) {
  return t.andererAuftraggeber
    ? { style: { color: OTHER_CLIENT_COLOR, fontWeight: 600 }, title: "Anderer Auftraggeber" }
    : {};
}

// Pflichtfelder: eine Tour darf nur gespeichert werden, wenn all diese Felder
// ausgefüllt sind. Kostenfelder (außer Fracht/Maut/Diesel, s. Vorschlagswerte)
// und Bemerkungen bleiben bewusst optional, da sie nicht bei jeder Tour anfallen.
const REQUIRED_FIELDS = [
  { key: "datum", label: "Datum" },
  { key: "lkw", label: "LKW" },
  { key: "fahrer", label: "Fahrer" },
  { key: "auftragsNr", label: "Auftrags-Nr." },
  { key: "containerNr", label: "Container-Nr." },
  { key: "kunde", label: "Kunde" },
  { key: "plz", label: "PLZ" },
  { key: "ort", label: "Ort" },
  { key: "ankunft", label: "Ankunft" },
  { key: "abfahrt", label: "Abfahrt" },
  { key: "km", label: "Abrechnungs-KM" },
  { key: "status", label: "Status" },
];

function getMissingFields(t) {
  return REQUIRED_FIELDS.filter(({ key }) => {
    if (t.andererAuftraggeber && ANDERER_NICHT_PFLICHT.includes(key)) return false;
    const v = t[key];
    return v === undefined || v === null || String(v).trim() === "";
  }).map(({ key }) => key);
}

function missingLabel(keys) {
  return REQUIRED_FIELDS.filter((f) => keys.includes(f.key)).map((f) => f.label).join(", ");
}

function fieldStyle(key, errors) {
  return errors.includes(key) ? { borderColor: DANGER, background: DANGER_BG } : undefined;
}

// Status-Auswahl soll immer farbig erkennbar sein (wie die Status-Badges in
// den Tabellen) - bei fehlendem Wert greift wie gewohnt die Fehler-Markierung.
function statusFieldStyle(status, errors) {
  if (status) {
    const sc = statusColors(status);
    return { background: sc.bg, color: sc.text, fontWeight: 700, borderColor: sc.text };
  }
  return fieldStyle("status", errors);
}

// ---------------------------------------------------- Frachtbrief-Import --
// Wandelt ein von der KI erkanntes deutsches Datum (TT.MM.JJJJ, ggf. mit "-"
// oder "/" statt ".") ins HTML-date-Format (YYYY-MM-DD) um. Liefert "" bei
// nicht erkennbarem Format, statt zu raten.
function parseFrachtbriefDatum(raw) {
  if (!raw) return "";
  const m = String(raw).trim().match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/);
  if (!m) return "";
  const [, t, mo, j] = m;
  return `${j}-${mo.padStart(2, "0")}-${t.padStart(2, "0")}`;
}

// Vergleicht ein von der KI erkanntes Kennzeichen mit den Stammdaten (fleet) -
// Leerzeichen/Bindestriche werden ignoriert und Groß-/Kleinschreibung
// vereinheitlicht, damit z. B. "OF-RY500" als "OF RY 500" erkannt wird. Liefert
// null, wenn kein Fahrzeug aus den Stammdaten passt (bewusst kein Rätselraten -
// der Disponent wählt dann manuell aus).
function matchFleetPlate(raw, fleet) {
  if (!raw) return null;
  const norm = (s) => String(s).toUpperCase().replace(/[\s-]/g, "");
  const target = norm(raw);
  const exact = fleet.find((f) => norm(f.plate) === target);
  if (exact) return exact;
  // Handschrift ist oft nur um ein Zeichen daneben (z. B. "B-CY 3555" statt
  // "B-CY 3552"): gleich lange Kennzeichen mit genau einer abweichenden Stelle
  // gelten als Treffer, aber nur wenn es dafür genau EINEN Kandidaten gibt -
  // das Ergebnis wird als fuzzy markiert, damit die UI zur Prüfung auffordert.
  const near = fleet.filter((f) => {
    const p = norm(f.plate);
    return p.length === target.length && [...p].filter((c, i) => c !== target[i]).length === 1;
  });
  return near.length === 1 ? { ...near[0], fuzzy: true } : null;
}

// Wandelt eine von der KI erkannte Uhrzeit in das von <input type="time">
// zwingend benötigte Format HH:MM (24h, mit führender Null) um. Ohne exaktes
// Format zeigt der Browser den Wert im Zeitfeld gar nicht an - wirkt dann so,
// als hätte die Erkennung die Uhrzeit übersehen, obwohl sie nur nicht ins
// erwartete Format passte (z. B. "8:30" statt "08:30", oder "8.30 Uhr").
function parseFrachtbriefZeit(raw) {
  if (!raw) return "";
  // Auch Schreibweisen wie "0850h", "08.50 h" oder "9:20h" (Fahrer hängen oft
  // ein "h" an) - Zusatz "uhr"/"h" wird vor dem Muster-Abgleich entfernt.
  const cleaned = String(raw).trim().toLowerCase().replace(/uhr/g, "").replace(/\s*h\.?$/, "").trim();
  let h, min;
  let m = cleaned.match(/^(\d{1,2})[:.,\s](\d{2})$/);
  if (m) {
    h = Number(m[1]);
    min = Number(m[2]);
  } else {
    m = cleaned.match(/^(\d{3,4})$/);
    if (m) {
      const digits = m[1].padStart(4, "0");
      h = Number(digits.slice(0, 2));
      min = Number(digits.slice(2));
    }
  }
  if (h === undefined || Number.isNaN(h) || Number.isNaN(min) || h > 23 || min > 59) return "";
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

// Bringt eine Container-Nummer ins im Team übliche Format XXXX999999-9 (4
// Buchstaben + 6 Ziffern + Prüfziffer nach Bindestrich, z. B. "HAMU123446-7")
// - erkennt das Muster unabhängig davon, ob im erkannten/getippten Text
// Leerzeichen, Punkte oder Bindestriche stehen. Passt das Muster nicht (z. B.
// unvollständig erkannt), wird nur großgeschrieben statt geraten.
function normalizeContainerNr(raw) {
  if (!raw) return raw;
  const compact = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = compact.match(/^([A-Z]{4})(\d{6})(\d)$/);
  if (m) return `${m[1]}${m[2]}-${m[3]}`;
  return String(raw).toUpperCase();
}

// Sicherheitsnetz für den Frachtbrief-Import: schneidet gängige
// Rechtsform-Zusätze ab, falls die KI trotz Anweisung im Tool-Schema den
// vollen Firmennamen liefert ("Pollmeier Recycling GmbH & Co. KG" statt nur
// "Pollmeier") - im Team wird durchgängig der kurze, gängige Name erfasst.
function shortenKundeName(raw) {
  if (!raw) return raw;
  let s = String(raw).trim();
  const suffixes = [
    /\s*gmbh\s*&\s*co\.?\s*kg\.?$/i,
    /\s*mbh\s*&\s*co\.?\s*kg\.?$/i,
    /\s*&\s*co\.?\s*kg\.?$/i,
    /\s*gmbh\.?$/i,
    /\s*mbh\.?$/i,
    /\s*kg\.?$/i,
    /\s*ohg\.?$/i,
    /\s*e\.?\s*k\.?$/i,
    /\s*ag\.?$/i,
    /\s*se\.?$/i,
  ];
  let changed = true;
  while (changed) {
    changed = false;
    for (const re of suffixes) {
      const stripped = s.replace(re, "").trim();
      if (stripped && stripped !== s) {
        s = stripped;
        changed = true;
      }
    }
  }
  return s;
}

// Zuverlässiger als reines Suffix-Abschneiden: bildet einen (ggf. noch
// langen) erkannten Kundennamen auf den im Team tatsächlich verwendeten
// Kurznamen aus den Stammdaten (customers) ab, z.B. "Pollmeier Recycling
// Handels GmbH" -> "Pollmeier", sofern "Pollmeier" als Kunde bekannt ist -
// auch wenn der lange Name keinen der in shortenKundeName bekannten
// Rechtsform-Zusätze trägt. Bevorzugt bei mehreren passenden Präfixen den
// längsten (spezifischsten) Treffer. Liefert null, wenn kein bekannter
// Kunde als Präfix passt (z.B. wirklich neuer Kunde).
function matchKnownCustomerName(raw, customers) {
  if (!raw) return null;
  const target = String(raw).trim().toLowerCase();
  if (!target) return null;
  let best = null;
  for (const c of customers) {
    const name = (c.name || "").trim();
    const nameLower = name.toLowerCase();
    if (!nameLower) continue;
    if (target === nameLower) return c.name;
    if (target.startsWith(nameLower)) {
      const next = target[nameLower.length];
      // Nur bei Wortgrenze übernehmen, damit z.B. "Merck" nicht fälschlich
      // in "Merckle" matcht.
      if (next === undefined || /[^a-zäöüß0-9]/i.test(next)) {
        if (!best || name.length > best.length) best = name;
      }
    }
  }
  return best;
}

// Manche Kunden haben mehrere Standorte unter demselben kurzen Namen, aber
// deutlich unterschiedlicher Entfernung (z. B. "Pollmeier" in Aschaffenburg
// und in Creuzburg). Beim Frachtbrief-Import kommt der Kundenname meist
// zuverlässig durch, PLZ/Ort dagegen manchmal gar nicht oder unsicher. Wenn
// die erfassten km eindeutig zu einem der aus der Touren-Historie bekannten
// Standorte passen, wird dessen PLZ/Ort übernommen statt der (ggf. falschen
// oder fehlenden) KI-Erkennung. Liefert null, wenn der Kunde nur einen
// bekannten Standort hat (keine Mehrdeutigkeit) oder gar keine Historie.
function findCustomerLocationByKm(kundeName, km, tours) {
  if (!kundeName || !km) return null;
  const target = String(kundeName).trim().toLowerCase();
  const kmNum = Number(km);
  if (!target || !kmNum || Number.isNaN(kmNum)) return null;

  const groups = new Map();
  for (const t of tours) {
    if ((t.kunde || "").trim().toLowerCase() !== target) continue;
    if (!t.km) continue;
    const key = `${t.plz || ""}|${t.ort || ""}`;
    if (!groups.has(key)) groups.set(key, { plz: t.plz || "", ort: t.ort || "", kms: [] });
    groups.get(key).kms.push(Number(t.km));
  }
  if (groups.size <= 1) return null;

  let best = null;
  let bestDiff = Infinity;
  for (const g of groups.values()) {
    const avgKm = g.kms.reduce((a, b) => a + b, 0) / g.kms.length;
    const diff = Math.abs(avgKm - kmNum);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = { plz: g.plz, ort: g.ort, avgKm };
    }
  }
  return best;
}

// Feld-Style für "Neue Tour": Pflichtfeld-Fehler (rot) geht vor unsicher von
// der KI erkannten Feldern (dunkles Amber) geht vor einfach nur automatisch
// aus dem Frachtbrief übernommenen Feldern (helles Amber) - so bleibt auf
// einen Blick erkennbar, was besonders genau geprüft werden sollte.
function fbFieldStyle(key, fbInfo, errors) {
  if (errors.includes(key)) return { borderColor: DANGER, background: DANGER_BG };
  if (fbInfo && fbInfo.unsure.has(key)) return { borderColor: AMBER_DARK, background: WARN_BG };
  if (fbInfo && fbInfo.filled.includes(key)) return { borderColor: AMBER, background: "#FFFBF2" };
  return undefined;
}

// Preisreferenz für "Neue Tour" (Infobox rechts). Reine Anzeige/Hilfe - wird
// nirgends automatisch verrechnet, damit falsch übertragene Sätze im
// Frachtbrief nicht unbemerkt einfließen.
// Vorbelegung der Stammdaten (nur wirksam, solange noch keine eigenen Daten
// gespeichert sind - siehe Ladelogik in useEffect). Miet-LKW werden über das
// note-Feld gekennzeichnet und in Stammdaten als Badge angezeigt.
const SEED_FLEET = [
  { plate: "OF RY 500", driver: "", startKm: 707322, startKmDatum: "2026-01-01", note: "", startKmHistory: [] },
  { plate: "OF RY 700", driver: "", startKm: 682273, startKmDatum: "2026-01-01", note: "", startKmHistory: [] },
  { plate: "OF RY 750", driver: "", startKm: 497576, startKmDatum: "2026-01-01", note: "", startKmHistory: [] },
  { plate: "OF RY 800", driver: "", startKm: 490037, startKmDatum: "2026-01-01", note: "", startKmHistory: [] },
  { plate: "OF RY 850", driver: "", startKm: 436746, startKmDatum: "2026-01-01", note: "", startKmHistory: [] },
  { plate: "B-CY 3552", driver: "", startKm: 11013, startKmDatum: "2026-07-27", note: "Miet-LKW", startKmHistory: [] },
];

// Feste Blockfarben je LKW für die Wochen-Kontrolle, übernommen aus den
// LKW-Blockköpfen der Original-Excel (KW-Wochenblätter). Miet-LKW (ohne
// eigene Farbe in der Excel, dort gemeinsam als "Miet-LKW" geführt) sowie
// künftig neu angelegte Fahrzeuge bekommen die neutrale Grau-Farbe.
const LKW_BLOCK_COLORS = {
  "OF RY 500": "#B8CCE4",
  "OF RY 700": "#C6D6BE",
  "OF RY 750": "#E0D3B8",
  "OF RY 800": "#CFC6DA",
  "OF RY 850": "#B7D6D3",
  "B-CY 3552": "#D2D2D2",
};
function lkwBlockColor(plate) {
  return LKW_BLOCK_COLORS[plate] || "#E4E7EB";
}

const SEED_DRIVERS = ["Serdar", "Dawid", "Gregor", "Patryk", "Artur", "Sabri", "Hakan", "Özgür", "Ersatzfahrer"];

// range = Anzeige in der Infobox, max/betrag = Grundlage für die automatische
// Fracht-Berechnung aus dem Abrechnungs-KM-Feld (siehe calcFracht).
const STAFFELRATEN = [
  { range: "01 – 20", max: 20, betrag: 122 },
  { range: "21 – 30", max: 30, betrag: 142 },
  { range: "31 – 40", max: 40, betrag: 158 },
  { range: "41 – 50", max: 50, betrag: 173 },
  { range: "51 – 60", max: 60, betrag: 190 },
  { range: "61 – 70", max: 70, betrag: 209 },
  { range: "71 – 80", max: 80, betrag: 220 },
  { range: "81 – 90", max: 90, betrag: 233 },
  { range: "91 – 100", max: 100, betrag: 244 },
  { range: "101 – 110", max: 110, betrag: 255 },
];
// Ab KM 111: Grundbetrag der letzten Staffel (255 €, bis 110 KM) plus die
// restlichen KM mit diesem Satz je KM.
const STAFFEL_KM_PREIS = 2.4;

// Fracht automatisch aus den Staffelraten berechnen, sobald Abrechnungs-KM
// eingetragen wird (siehe "Neue Tour"/"Tour bearbeiten"). Bis 110 KM gilt der
// passende Staffel-Betrag, ab 111 KM der Grundbetrag der letzten Staffel plus
// die darüber hinausgehenden KM à 2,40 €.
function calcFracht(km) {
  const k = Number(km);
  if (!k || k <= 0) return "";
  const letzteStaffel = STAFFELRATEN[STAFFELRATEN.length - 1];
  let betrag;
  if (k <= letzteStaffel.max) {
    const bracket = STAFFELRATEN.find((s) => k <= s.max);
    betrag = bracket ? bracket.betrag : letzteStaffel.betrag;
  } else {
    betrag = letzteStaffel.betrag + (k - letzteStaffel.max) * STAFFEL_KM_PREIS;
  }
  return Math.round(betrag * 100) / 100;
}

const TERMINALRATEN = [
  { terminal: "Frankfurt-Ost (DBI / TFG / Contargo)", betrag: "50,00", note: "inkl. Maut, TFS" },
  { terminal: "Mainz / Gustavsburg", betrag: "65,00", note: "inkl. Maut, TFS" },
  { terminal: "Ludwigshafen / Mannheim", betrag: "240,00", note: "inkl. Maut, TFS" },
  { terminal: "Koblenz", betrag: "250,00", note: "inkl. Maut, TFS" },
  { terminal: "Germersheim", betrag: "260,00", note: "nur bei Fremddepot" },
];

// Farbige Kopfzeile + Icon-Badge für die reinen Info-/Referenzboxen (Staffelraten,
// Terminal-Pauschalen, Diesel-Index) - rein optisch, damit diese von den
// eigentlichen Eingabe-Karten unterscheidbar sind und die Ansicht insgesamt
// weniger eintönig wirkt.
function InfoBoxHeader({ icon: Icon, badgeBg, iconColor, title }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
      <div style={{
        width: 30, height: 30, borderRadius: 8, background: badgeBg, flexShrink: 0,
        display: "flex", alignItems: "center", justifyContent: "center",
      }}>
        <Icon size={15} color={iconColor} />
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, color: MARINE }}>{title}</div>
    </div>
  );
}

function RatesInfoBox() {
  return (
    <>
      <div style={{ flex: "1 1 260px", minWidth: 240, background: CARD, border: `1px solid ${BORDER}`, borderTop: `3px solid ${AMBER}`, borderRadius: 12, padding: 18 }}>
        <InfoBoxHeader icon={TrendingUp} badgeBg={AMBER} iconColor={AMBER_DARK} title="Staffelraten" />
        <div style={{ fontSize: 11, color: TEXT_MUTED, marginBottom: 10 }}>einfache Entfernung gem. Frachtbrief</div>
        <table>
          <thead>
            <tr><th>KM</th><th style={{ textAlign: "right" }}>Betrag</th></tr>
          </thead>
          <tbody>
            {STAFFELRATEN.map((s) => (
              <tr key={s.range}>
                <td className="mono" style={{ fontSize: 12, padding: "6px 4px" }}>{s.range}</td>
                <td className="mono" style={{ fontSize: 12, padding: "6px 4px", textAlign: "right" }}>
                  € {s.betrag.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </td>
              </tr>
            ))}
            <tr>
              <td className="mono" style={{ fontSize: 12, padding: "6px 4px" }}>ab km 111</td>
              <td className="mono" style={{ fontSize: 12, padding: "6px 4px", textAlign: "right" }}>€ 2,40</td>
            </tr>
            <tr>
              <td style={{ fontSize: 12, padding: "6px 4px", border: "none" }}>
                Maut
                <div style={{ fontSize: 10, color: TEXT_MUTED }}>pro Maut-km gem. Frachtbrief</div>
              </td>
              <td className="mono" style={{ fontSize: 12, padding: "6px 4px", textAlign: "right", border: "none" }}>€ 0,35</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div style={{ flex: "1 1 260px", minWidth: 240, background: CARD, border: `1px solid ${BORDER}`, borderTop: `3px solid ${MARINE_LIGHT}`, borderRadius: 12, padding: 18 }}>
        <InfoBoxHeader icon={MapPin} badgeBg={MARINE_LIGHT} iconColor="#fff" title="Terminal-Pauschalen" />
        <table>
          <thead>
            <tr><th>Terminal</th><th style={{ textAlign: "right" }}>Betrag</th></tr>
          </thead>
          <tbody>
            {TERMINALRATEN.map((t, i) => (
              <tr key={t.terminal}>
                <td style={{ fontSize: 12, padding: "6px 4px", border: i === TERMINALRATEN.length - 1 ? "none" : undefined }}>
                  {t.terminal}
                  {t.note && <div style={{ fontSize: 10, color: TEXT_MUTED }}>{t.note}</div>}
                </td>
                <td className="mono" style={{ fontSize: 12, padding: "6px 4px", textAlign: "right", border: i === TERMINALRATEN.length - 1 ? "none" : undefined }}>
                  € {t.betrag}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// Farbige Seitenüberschrift je Tab (Icon-Badge in Marine + Titel/Subtitel),
// passend zum Farbschema der App (Kopfleiste/Amber-Akzent) statt einer
// reinen Textzeile - macht die einzelnen Ansichten auf den ersten Blick
// unterscheidbar.
function PageHeading({ icon: Icon, title, subtitle }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20 }}>
      <div style={{
        width: 38, height: 38, borderRadius: 10, background: MARINE, flexShrink: 0,
        display: "flex", alignItems: "center", justifyContent: "center",
      }}>
        <Icon size={18} color={AMBER} />
      </div>
      <div>
        <div style={{ fontSize: 18, fontWeight: 700, color: MARINE, letterSpacing: 0.1 }}>{title}</div>
        {subtitle && <div style={{ fontSize: 11.5, color: TEXT_MUTED, marginTop: 1 }}>{subtitle}</div>}
      </div>
    </div>
  );
}

// Autocomplete fürs Kunde-Feld (Neue Tour + Tour bearbeiten): filtert die
// customers-Tabelle client-seitig nach Teilstring (max. 8 Treffer), zeigt
// PLZ/Ort/Maut-Vorschlag pro Treffer und ruft bei Auswahl onSelect(customer)
// auf, damit der Aufrufer PLZ/Ort/Maut ins Formular übernehmen kann. Das
// Textfeld bleibt frei beschreibbar - auch Kunden, die noch nicht in der
// Tabelle stehen, lassen sich weiterhin eintippen.
function CustomerAutocomplete({ value, onChange, onSelect, customers, style }) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);

  const q = (value || "").trim().toLowerCase();
  const matches = q.length === 0 ? [] : customers.filter((c) => `${c.name} ${c.ort || ""}`.toLowerCase().includes(q)).slice(0, 8);

  return (
    <div style={{ position: "relative" }}>
      <input
        value={value}
        style={style}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setHighlighted(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || matches.length === 0) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setHighlighted((h) => Math.min(h + 1, matches.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHighlighted((h) => Math.max(h - 1, 0)); }
          else if (e.key === "Enter" && matches[highlighted]) { e.preventDefault(); onSelect(matches[highlighted]); setOpen(false); }
          else if (e.key === "Escape") { setOpen(false); }
        }}
      />
      {open && matches.length > 0 && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, zIndex: 20, background: CARD,
          border: `1px solid ${BORDER}`, borderRadius: 8, marginTop: 4, maxHeight: 220, overflowY: "auto",
          boxShadow: "0 4px 14px rgba(0,0,0,0.12)",
        }}>
          {matches.map((c, i) => (
            <div key={c.id} onMouseDown={() => { onSelect(c); setOpen(false); }}
              style={{
                padding: "8px 12px", fontSize: 12.5, cursor: "pointer",
                background: i === highlighted ? BG : "transparent",
                borderBottom: i < matches.length - 1 ? `1px solid ${BORDER}` : "none",
              }}>
              <div style={{ fontWeight: 500 }}>{c.name}</div>
              <div style={{ fontSize: 11, color: TEXT_MUTED }}>
                {c.plz} {c.ort}{c.defaultMaut !== "" && c.defaultMaut !== null ? ` · Maut-Vorschlag ${euro(c.defaultMaut)}` : ""}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ Ladestellen --
// Eine Ladestelle = Kunde + Ort. Seite zum Bearbeiten, Zusammenführen von
// Dubletten, Löschen (nur ohne Touren), mit Umsätzen und der Maut, die bei
// neuen Touren vorgeschlagen wird. Die Daten stehen in der Tabelle
// "ladestellen"; Umsätze werden hier aus den Touren berechnet.
function lsKey(kunde, ort) {
  return `${(kunde || "").trim().toLowerCase()}|${(ort || "").trim().toLowerCase()}`;
}

// Für die Dubletten-Vorschläge: Rechtsformen und Satzzeichen ignorieren.
function lsNormName(s) {
  return String(s || "").toLowerCase().replace(/&/g, " und ").replace(/[^a-z0-9äöüß ]/g, " ")
    .split(/\s+/).filter((w) => w && !["gmbh", "ag", "kg", "co", "mbh", "ohg", "se", "ug", "und"].includes(w)).join(" ");
}
function lsNormOrt(s) {
  return String(s || "").toLowerCase().replace(/ß/g, "ss").replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/[^a-z0-9]/g, "");
}

function LadestellenSeite({ ladestellen, tours, onChanged }) {
  const [q, setQ] = useState("");
  const [jahr, setJahr] = useState("ALLE");
  const [sort, setSort] = useState("kunde");
  const [edit, setEdit] = useState(null);
  const [merge, setMerge] = useState(null);
  const [mergeSuche, setMergeSuche] = useState("");
  const [mergeZiel, setMergeZiel] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState("");
  const [hinweis, setHinweis] = useState("");

  const jahre = useMemo(() => {
    const set = new Set();
    tours.forEach((t) => { if (t.datum) set.add(String(t.datum).slice(0, 4)); });
    return [...set].sort().reverse();
  }, [tours]);

  const stats = useMemo(() => {
    const m = new Map();
    tours.forEach((t) => {
      const k = lsKey(t.kunde, t.ort);
      let s = m.get(k);
      if (!s) { s = { alle: 0, n: 0, umsatz: 0, last: "", lastMautDatum: "", lastMaut: null, ids: [] }; m.set(k, s); }
      s.alle += 1;
      s.ids.push(t.id);
      if ((t.datum || "") > s.last) s.last = t.datum || "";
      if (!t.andererAuftraggeber && Number(t.maut) > 0 && (t.datum || "") >= s.lastMautDatum) {
        s.lastMautDatum = t.datum || ""; s.lastMaut = Number(t.maut);
      }
      if (jahr === "ALLE" || String(t.datum || "").slice(0, 4) === jahr) {
        s.n += 1; s.umsatz += gesamt(t);
      }
    });
    return m;
  }, [tours, jahr]);

  const leer = { alle: 0, n: 0, umsatz: 0, last: "", lastMaut: null, ids: [] };
  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    let list = ladestellen.map((l) => ({ ...l, s: stats.get(lsKey(l.kunde, l.ort)) || leer }));
    if (ql) list = list.filter((l) => `${l.kunde} ${l.plz} ${l.ort}`.toLowerCase().includes(ql));
    const cmpName = (a, b) => a.kunde.localeCompare(b.kunde, "de") || a.ort.localeCompare(b.ort, "de");
    if (sort === "umsatz") list.sort((a, b) => b.s.umsatz - a.s.umsatz || cmpName(a, b));
    else if (sort === "touren") list.sort((a, b) => b.s.n - a.s.n || cmpName(a, b));
    else if (sort === "letzte") list.sort((a, b) => (b.s.last || "").localeCompare(a.s.last || "") || cmpName(a, b));
    else list.sort(cmpName);
    return list;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ladestellen, stats, q, sort]);

  const summe = rows.reduce((a, l) => a + l.s.umsatz, 0);

  // Mögliche Dubletten: gleicher Kunde UND gleicher Ort, nur anders geschrieben
  // (z. B. "Evonik" / "EVONIK" / "Evonik Industries" in Weiterstadt oder
  // "Gross-gerau" / "Groß-Gerau"). Gleicher Kunde mit anderem Ort ist eine
  // eigene Ladestelle und wird nie vorgeschlagen.
  const dubletten = useMemo(() => {
    const map = new Map();
    ladestellen.forEach((l) => {
      const n = lsNormName(l.kunde);
      const o = lsNormOrt(l.ort);
      if (!n || !o) return;
      const k = `${n}|${o}`;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(l);
    });
    const out = [];
    map.forEach((arr) => {
      if (arr.length < 2) return;
      out.push(arr.map((a) => ({ ...a, s: stats.get(lsKey(a.kunde, a.ort)) || leer }))
        .sort((a, b) => b.s.alle - a.s.alle));
    });
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ladestellen, stats]);

  async function run(fn, okText) {
    setBusy(true); setFehler(""); setHinweis("");
    try {
      await fn();
      await onChanged();
      if (okText) setHinweis(okText);
      return true;
    } catch (e) {
      setFehler("Speichern fehlgeschlagen: " + (e && e.message ? e.message : e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function saveMaut(l, wert) {
    const v = String(wert).trim().replace(",", ".");
    const neu = v === "" ? "" : Number(v);
    if (neu !== "" && Number.isNaN(neu)) { setFehler("Maut muss eine Zahl sein."); return; }
    if (neu === l.maut) return;
    run(() => db.ladestelleAendern(l.id, { maut: neu }));
  }

  async function saveEdit() {
    const e = edit;
    if (!e.kunde.trim() || !e.ort.trim()) { setFehler("Kunde und Ort dürfen nicht leer sein."); return; }
    const alt = ladestellen.find((l) => l.id === e.id);
    const neuKey = lsKey(e.kunde, e.ort);
    if (ladestellen.some((l) => l.id !== e.id && lsKey(l.kunde, l.ort) === neuKey)) {
      setFehler(`"${e.kunde.trim()} · ${e.ort.trim()}" gibt es schon. Bitte stattdessen "Zusammenführen" benutzen.`);
      return;
    }
    const ok = await run(async () => {
      await db.ladestelleAendern(e.id, { kunde: e.kunde, plz: e.plz, ort: e.ort, notiz: e.notiz });
      const geaendert = alt.kunde !== e.kunde.trim() || alt.ort !== e.ort.trim() || (alt.plz || "") !== e.plz.trim();
      if (geaendert) {
        const ids = (stats.get(lsKey(alt.kunde, alt.ort)) || leer).ids;
        if (ids.length) await db.toursUmschreiben(ids, { kunde: e.kunde.trim(), plz: e.plz.trim(), ort: e.ort.trim() });
      }
    }, "Gespeichert.");
    if (ok) setEdit(null);
  }

  async function doMerge(quelle, ziel) {
    const ids = (stats.get(lsKey(quelle.kunde, quelle.ort)) || leer).ids;
    return run(async () => {
      if (ids.length) await db.toursUmschreiben(ids, { kunde: ziel.kunde, plz: ziel.plz, ort: ziel.ort });
      if ((ziel.maut === "" || ziel.maut === null) && quelle.maut !== "" && quelle.maut !== null) {
        await db.ladestelleAendern(ziel.id, { maut: quelle.maut });
      }
      await db.ladestelleLoeschen(quelle.id);
    }, `Zusammengeführt: ${ids.length} ${ids.length === 1 ? "Tour" : "Touren"} jetzt bei "${ziel.kunde} · ${ziel.ort}".`);
  }

  async function dubletteZusammenfuehren(gruppe) {
    const ziel = gruppe[0];
    for (const quelle of gruppe.slice(1)) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await doMerge(quelle, ziel);
      if (!ok) break;
    }
  }

  const mergeKandidaten = merge
    ? ladestellen.filter((l) => l.id !== merge.id && (!mergeSuche.trim() || `${l.kunde} ${l.plz} ${l.ort}`.toLowerCase().includes(mergeSuche.trim().toLowerCase())))
      .sort((a, b) => (lsNormName(b.kunde) === lsNormName(merge.kunde)) - (lsNormName(a.kunde) === lsNormName(merge.kunde)) || a.kunde.localeCompare(b.kunde, "de") || a.ort.localeCompare(b.ort, "de"))
      .slice(0, 60)
    : [];
  const mergeZielObj = merge ? ladestellen.find((l) => l.id === mergeZiel) : null;

  return (
    <div>
      <PageHeading icon={MapPin} title="Ladestellen" subtitle="Eine Ladestelle = Kunde + Ort. Umsätze, Maut-Vorschlag, Dubletten bereinigen" />

      <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: "14px 18px", marginBottom: 14 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
          <div>
            <label>Suche</label>
            <input type="text" placeholder="Kunde, PLZ oder Ort …" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div>
            <label>Umsatz im Jahr</label>
            <select value={jahr} onChange={(e) => setJahr(e.target.value)}>
              <option value="ALLE">Alle Jahre</option>
              {jahre.map((j) => <option key={j} value={j}>{j}</option>)}
            </select>
          </div>
          <div>
            <label>Sortieren nach</label>
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="kunde">Kunde A–Z</option>
              <option value="umsatz">Umsatz (hoch zuerst)</option>
              <option value="touren">Anzahl Touren</option>
              <option value="letzte">Letzte Tour</option>
            </select>
          </div>
        </div>
        <div style={{ marginTop: 10, fontSize: 12.5, color: TEXT_MUTED }}>
          {rows.length} von {ladestellen.length} Ladestellen · Umsatz <span className="mono" style={{ fontWeight: 600 }}>{euro(summe)}</span>
        </div>
      </div>

      {fehler && (
        <div style={{ marginBottom: 12, fontSize: 12.5, color: DANGER, background: DANGER_BG, borderRadius: 8, padding: "10px 14px" }}>{fehler}</div>
      )}
      {hinweis && (
        <div style={{ marginBottom: 12, fontSize: 12.5, color: SUCCESS, background: "#E7F6EF", borderRadius: 8, padding: "10px 14px" }}>{hinweis}</div>
      )}

      {dubletten.length > 0 && (
        <div style={{ background: WARN_BG, border: `1px solid ${BORDER}`, borderRadius: 12, padding: "12px 16px", marginBottom: 14 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Mögliche Dubletten ({dubletten.length})</div>
          {dubletten.map((g) => (
            <div key={g.map((x) => x.id).join(",")} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "6px 0", borderTop: `1px solid ${BORDER}` }}>
              <div style={{ flex: 1, minWidth: 260, fontSize: 12.5 }}>
                {g.map((x, i) => (
                  <div key={x.id}>
                    {i === 0 ? "Behalten: " : "→ wird zusammengeführt: "}<b>{x.kunde}</b> · {x.plz} {x.ort} <span style={{ color: TEXT_MUTED }}>({x.s.alle} {x.s.alle === 1 ? "Tour" : "Touren"})</span>
                  </div>
                ))}
              </div>
              <button className="ghost" disabled={busy} onClick={() => dubletteZusammenfuehren(g)}>Zusammenführen</button>
            </div>
          ))}
        </div>
      )}

      <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Kunde</th><th>PLZ</th><th>Ort</th>
                <th style={{ textAlign: "right" }}>Touren</th>
                <th style={{ textAlign: "right" }}>Umsatz</th>
                <th>Letzte Tour</th>
                <th style={{ textAlign: "right" }}>Maut (Vorschlag)</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr><td colSpan={8} style={{ textAlign: "center", color: TEXT_MUTED, padding: 24 }}>Keine Ladestellen gefunden.</td></tr>
              )}
              {rows.map((l) => {
                const abw = l.s.lastMaut !== null && l.maut !== "" && Math.abs(l.s.lastMaut - Number(l.maut)) > 0.004;
                const fehltMaut = l.maut === "" && l.s.lastMaut !== null;
                const confirming = confirmDeleteId === l.id;
                return (
                  <tr key={l.id} title={l.notiz || undefined}>
                    <td style={{ fontWeight: 500 }}>{l.kunde}{l.notiz ? <span style={{ color: TEXT_MUTED, fontWeight: 400 }}> · {l.notiz}</span> : null}</td>
                    <td className="mono">{l.plz}</td>
                    <td>{l.ort}</td>
                    <td className="mono" style={{ textAlign: "right" }}>{l.s.n}</td>
                    <td className="mono" style={{ textAlign: "right" }}>{euro(l.s.umsatz)}</td>
                    <td className="mono">{l.s.last ? formatDateDMY(l.s.last) : "–"}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <MautFeld key={l.id + ":" + l.maut} wert={l.maut} disabled={busy} onSave={(v) => saveMaut(l, v)} />
                      {(abw || fehltMaut) && (
                        <div style={{ fontSize: 11, color: TEXT_MUTED, marginTop: 3 }}>
                          Letzte Tour: {euro(l.s.lastMaut)}{" "}
                          <button type="button" className="ghost" style={{ padding: "1px 6px", fontSize: 11 }} disabled={busy}
                            onClick={() => run(() => db.ladestelleAendern(l.id, { maut: l.s.lastMaut }))}>übernehmen</button>
                        </div>
                      )}
                    </td>
                    <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                      {confirming ? (
                        <span style={{ fontSize: 12 }}>
                          Löschen?{" "}
                          <button className="ghost" style={{ padding: "3px 8px", color: DANGER }} disabled={busy}
                            onClick={async () => { await run(() => db.ladestelleLoeschen(l.id), "Ladestelle gelöscht."); setConfirmDeleteId(null); }}>Ja</button>{" "}
                          <button className="ghost" style={{ padding: "3px 8px" }} onClick={() => setConfirmDeleteId(null)}>Nein</button>
                        </span>
                      ) : (
                        <>
                          <button className="ghost" style={{ padding: "4px 8px" }} title="Bearbeiten" disabled={busy}
                            onClick={() => { setFehler(""); setHinweis(""); setEdit({ id: l.id, kunde: l.kunde, plz: l.plz, ort: l.ort, notiz: l.notiz }); }}><Pencil size={13} /></button>{" "}
                          <button className="ghost" style={{ padding: "4px 8px" }} title="Mit anderer Ladestelle zusammenführen" disabled={busy}
                            onClick={() => { setFehler(""); setHinweis(""); setMerge(l); setMergeSuche(l.kunde); setMergeZiel(""); }}><Link2 size={13} /></button>{" "}
                          <button className="ghost" style={{ padding: "4px 8px", opacity: l.s.alle > 0 ? 0.35 : 1 }} disabled={busy || l.s.alle > 0}
                            title={l.s.alle > 0 ? `Hat ${l.s.alle} Touren - erst zusammenführen` : "Löschen"}
                            onClick={() => setConfirmDeleteId(l.id)}><Trash2 size={13} /></button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {edit && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 50, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setEdit(null); }}>
          <div style={{ background: CARD, borderRadius: 12, padding: 22, width: "100%", maxWidth: 440 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 14 }}>Ladestelle bearbeiten</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div style={{ gridColumn: "1 / -1" }}><label>Kunde *</label>
                <input value={edit.kunde} onChange={(e) => setEdit({ ...edit, kunde: e.target.value })} /></div>
              <div><label>PLZ</label>
                <input value={edit.plz} onChange={(e) => setEdit({ ...edit, plz: e.target.value })} /></div>
              <div><label>Ort *</label>
                <input value={edit.ort} onChange={(e) => setEdit({ ...edit, ort: e.target.value })} /></div>
              <div style={{ gridColumn: "1 / -1" }}><label>Notiz</label>
                <input value={edit.notiz} onChange={(e) => setEdit({ ...edit, notiz: e.target.value })} /></div>
            </div>
            <div style={{ fontSize: 11.5, color: TEXT_MUTED, marginTop: 10 }}>
              Ändern von Kunde, PLZ oder Ort wird auch in allen Touren dieser Ladestelle übernommen.
            </div>
            {fehler && <div style={{ marginTop: 10, fontSize: 12.5, color: DANGER }}>{fehler}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
              <button className="primary" disabled={busy} onClick={saveEdit}><Save size={15} /> Speichern</button>
              <button className="ghost" disabled={busy} onClick={() => setEdit(null)}><X size={15} /> Abbrechen</button>
            </div>
          </div>
        </div>
      )}

      {merge && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 50, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setMerge(null); }}>
          <div style={{ background: CARD, borderRadius: 12, padding: 22, width: "100%", maxWidth: 520, maxHeight: "90vh", overflowY: "auto" }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>Ladestelle zusammenführen</div>
            <div style={{ fontSize: 12.5, marginBottom: 12 }}>
              <b>{merge.kunde}</b> · {merge.plz} {merge.ort} ({(stats.get(lsKey(merge.kunde, merge.ort)) || leer).alle} Touren) wird aufgelöst. Wähle die Ladestelle, die <b>bleibt</b>:
            </div>
            <input type="text" placeholder="Suchen …" value={mergeSuche} onChange={(e) => setMergeSuche(e.target.value)} />
            <div style={{ border: `1px solid ${BORDER}`, borderRadius: 8, marginTop: 8, maxHeight: 240, overflowY: "auto" }}>
              {mergeKandidaten.length === 0 && <div style={{ padding: 12, fontSize: 12.5, color: TEXT_MUTED }}>Keine Treffer.</div>}
              {mergeKandidaten.map((l) => (
                <div key={l.id} onClick={() => setMergeZiel(l.id)}
                  style={{ padding: "8px 12px", fontSize: 12.5, cursor: "pointer", background: mergeZiel === l.id ? BG : "transparent", borderBottom: `1px solid ${BORDER}` }}>
                  <b>{l.kunde}</b> · {l.plz} {l.ort} <span style={{ color: TEXT_MUTED }}>({(stats.get(lsKey(l.kunde, l.ort)) || leer).alle} {(stats.get(lsKey(l.kunde, l.ort)) || leer).alle === 1 ? "Tour" : "Touren"})</span>
                </div>
              ))}
            </div>
            {mergeZielObj && (
              <div style={{ marginTop: 12, fontSize: 12.5, background: WARN_BG, borderRadius: 8, padding: "10px 12px" }}>
                Alle Touren von "{merge.kunde} · {merge.ort}" werden zu "{mergeZielObj.kunde} · {mergeZielObj.ort}". Die Ladestelle "{merge.kunde} · {merge.ort}" wird gelöscht.
              </div>
            )}
            {fehler && <div style={{ marginTop: 10, fontSize: 12.5, color: DANGER }}>{fehler}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
              <button className="primary" disabled={busy || !mergeZielObj}
                onClick={async () => { const ok = await doMerge(merge, mergeZielObj); if (ok) setMerge(null); }}>
                <Link2 size={15} /> Zusammenführen
              </button>
              <button className="ghost" disabled={busy} onClick={() => setMerge(null)}><X size={15} /> Abbrechen</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Maut-Eingabefeld in der Ladestellen-Tabelle: speichert beim Verlassen des
// Felds oder mit Enter.
function MautFeld({ wert, onSave, disabled }) {
  const [v, setV] = useState(wert === "" ? "" : String(wert));
  return (
    <input className="mono" type="text" inputMode="decimal" value={v} disabled={disabled}
      style={{ width: 90, textAlign: "right" }}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onSave(v)}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
  );
}

function gesamt(t) {
  return COSTFIELDS.reduce((sum, k) => sum + (Number(t[k]) || 0), 0);
}

// Farben 1:1 aus der Original-Excel übernommen (bedingte Formatierung je
// Status-Wert in den KW-Wochenblättern): Offen = Gelb, Reklamiert = Orange,
// Abgerechnet = Grün. Werden sowohl für den Zeilenhintergrund der
// Touren-Tabellen als auch für den Status-Text selbst verwendet.
function statusColors(status) {
  if (status === "Reklamiert") return { bg: "#FF9966", text: "#7A2E00" };
  if (status === "Teilabgerechnet") return { bg: "#B3D9FF", text: "#0B3D6B" };
  if (status === "Abgerechnet") return { bg: "#99FF99", text: "#1B5E20" };
  return { bg: "#FFFF99", text: "#6B5900" };
}

// Status-Badge für den Gutschriften-Abgleich (eigene vier Werte, nicht zu
// verwechseln mit dem Tour-Status oben).
function GutschriftStatusBadge({ status }) {
  const map = {
    abgerechnet: { label: "Abgerechnet", bg: "#99FF99", text: "#1B5E20", icon: CheckCircle2 },
    teilabgerechnet: { label: "Teilabgerechnet", bg: "#B3D9FF", text: "#0B3D6B", icon: CheckCircle2 },
    differenz: { label: "Differenz", bg: "#FF9966", text: "#7A2E00", icon: AlertTriangle },
    mehrdeutig: { label: "Mehrdeutig", bg: "#FDF1DD", text: "#8A5A10", icon: HelpCircle },
    nicht_gefunden: { label: "Nicht gefunden", bg: "#E1E6EC", text: "#64707C", icon: HelpCircle },
  };
  const s = map[status] || map.nicht_gefunden;
  const Icon = s.icon;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, fontWeight: 700,
      color: s.text, background: s.bg, borderRadius: 6, padding: "3px 8px",
    }}>
      <Icon size={12} /> {s.label}
    </span>
  );
}

export default function TourenApp() {
  const [tours, setTours] = useState([]);
  const [fleet, setFleet] = useState([]);
  const [einsatz, setEinsatz] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState("dashboard");
  const [fuhrparkReiter, setFuhrparkReiter] = useState("uebersicht");
  // Mobile: Seitenleiste ist per Default eingeklappt (offscreen) und wird über
  // den Hamburger-Button in der mobilen Kopfleiste ein-/ausgeblendet.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  // "Neue Tour": Felder sind erst nach Klick auf "Tour erfassen starten" (oder
  // nach einem Frachtbrief-Upload) aktiv.
  const [tourStarted, setTourStarted] = useState(false);
  // Frachtbrief-Import (nur "Neue Tour"): fbLoading während des Auslesens,
  // fbError bei Fehlern, fbInfo = { filled: string[], unsure: Set<string>,
  // lkwWarn, timeWarn } solange zuletzt übernommene Werte noch nicht
  // bestätigt/gespeichert wurden (steuert die Amber-Markierung der Felder).
  const [fbLoading, setFbLoading] = useState(false);
  const [fbError, setFbError] = useState("");
  const [fbInfo, setFbInfo] = useState(null);
  // Fahrer-App: Eingangs-Zeile, aus der "Neue Tour" gerade befüllt wurde (wird
  // beim Speichern mit der Tour verknüpft und erledigt) + Anzahl neuer Briefe
  // für die Seitenleiste.
  const [eingangRow, setEingangRow] = useState(null);
  const [eingangNeu, setEingangNeu] = useState(0);
  const [eingangReload, setEingangReload] = useState(0);
  // Hinweis unter dem Kunde-Feld ("Neue Tour"), woher die Vorbelegung stammt.
  const [kundeFillNote, setKundeFillNote] = useState(null); // { kunde, text }
  // Gutschriften-Abgleich: gsLoading während PDF-Auslesen+Abgleich,
  // gsPreview = { meta, positionen } solange noch nicht übernommen (erst nach
  // Klick auf "Übernehmen" werden Status/DB tatsächlich geändert), gsApplying
  // während des Schreibens, gsResult = letzte Zusammenfassung nach dem
  // Übernehmen. gsReview = laufende, Import-übergreifende Prüfliste.
  const [gsLoading, setGsLoading] = useState(false);
  const [gsError, setGsError] = useState("");
  const [gsPreview, setGsPreview] = useState(null);
  const [gsApplying, setGsApplying] = useState(false);
  const [gsResult, setGsResult] = useState(null);
  const [gsReview, setGsReview] = useState([]);
  const [gsReviewLoading, setGsReviewLoading] = useState(false);
  const [gsReviewError, setGsReviewError] = useState("");
  // Dialog "Touren manuell zuweisen": { quelle: "preview"|"review", index
  // (Vorschau) bzw. id (Prüfliste), position, vorbelegt, belegtIds }.
  const [gsZuweisen, setGsZuweisen] = useState(null);
  // Gutschrift-Historie (tour_gutschriften) der gerade bearbeiteten Tour.
  const [editGsHistory, setEditGsHistory] = useState(null);
  // Gutschrift-Position, aus der das Bearbeiten-Fenster geöffnet wurde (für den
  // Vergleich je Kostenart im Fenster): { positionId?, orderNr, betrag, zeilen,
  // belegNr }. gsAusbuchenNotiz: Pflicht-Grund beim Ausbuchen einer Differenz.
  const [editGsVergleich, setEditGsVergleich] = useState(null);
  const [gsAusbuchenOffen, setGsAusbuchenOffen] = useState(false);
  const [gsAusbuchenNotiz, setGsAusbuchenNotiz] = useState("");
  const [gsBusy, setGsBusy] = useState(false);
  const [editId, setEditId] = useState(null);
  const [editForm, setEditForm] = useState(null);
  useEffect(() => {
    setEditGsHistory(null);
    if (!editId) return;
    let aktiv = true;
    db.fetchTourGutschriften(editId).then((d) => { if (aktiv) setEditGsHistory(d); }).catch(() => {});
    return () => { aktiv = false; };
  }, [editId]);
  // Gesetzt, wenn das Bearbeiten-Fenster über die Gutschriften-Prüfliste
  // geöffnet wurde (id der Prüflisten-Zeile) - beim Speichern wird diese
  // Zeile dann automatisch als erledigt markiert, siehe saveEdit().
  const [editFromGutschriftId, setEditFromGutschriftId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [search, setSearch] = useState({ nr: "", containerNr: "", kunde: "", plz: "", ort: "", lkw: "", status: "" });
  // Suche: id der Tour, deren Status gerade per Schnellauswahl geändert wird
  // (Klick auf "Status ändern" neben "Bearbeiten") - ohne das volle
  // Bearbeiten-Fenster zu öffnen.
  const [quickStatusId, setQuickStatusId] = useState(null);
  // Touren-Tab: Monatsfilter oberhalb der Liste.
  const [tourenMonat, setTourenMonat] = useState("ALLE");
  // Touren-Tab: weitere Filter (Datum von/bis, KW, Kunde, Kennzeichen, Status, Fahrer).
  const TOUREN_FILTER_LEER = { von: "", bis: "", kw: "ALLE", kunde: "", lkw: "ALLE", status: "ALLE", fahrer: "ALLE" };
  const [tourenFilter, setTourenFilter] = useState(TOUREN_FILTER_LEER);
  const [dashFilters, setDashFilters] = useState({
    jahr: "ALLE", lkw: "ALLE", fahrer: "ALLE", monat: "ALLE", kw: "ALLE",
    von: "", bis: "",
  });
  const [saveNote, setSaveNote] = useState("");
  const [dupWarning, setDupWarning] = useState(null);
  const [newPlate, setNewPlate] = useState("");

  // Anzahl neuer Frachtbriefe aus der Fahrer-App (Seitenleiste), jede Minute.
  useEffect(() => {
    let aktiv = true;
    const zaehlen = async () => {
      const { count } = await supabase.from("frachtbrief_eingang").select("id", { count: "exact", head: true }).eq("status", "neu");
      if (aktiv && typeof count === "number") setEingangNeu(count);
    };
    zaehlen();
    const iv = setInterval(zaehlen, 60000);
    return () => { aktiv = false; clearInterval(iv); };
  }, []);
  const [importStatus, setImportStatus] = useState("");
  const [importPreview, setImportPreview] = useState(null);
  const [newDriver, setNewDriver] = useState("");
  const [newStartKm, setNewStartKm] = useState("");
  const [newStartKmDatum, setNewStartKmDatum] = useState("");
  const [editingStartKm, setEditingStartKm] = useState(null);
  const [editKmValue, setEditKmValue] = useState("");
  const [editKmDatum, setEditKmDatum] = useState("");
  const [confirmingKmChange, setConfirmingKmChange] = useState(false);
  const [expandedKmHistory, setExpandedKmHistory] = useState({});
  const [newMiete, setNewMiete] = useState(false);
  const [confirmDeleteFleet, setConfirmDeleteFleet] = useState(null);
  const [drivers, setDrivers] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [ladestellen, setLadestellen] = useState([]);
  const ladeSyncRef = useRef(false);
  const [newDriverName, setNewDriverName] = useState("");
  const [confirmDeleteDriver, setConfirmDeleteDriver] = useState(null);
  const [storageError, setStorageError] = useState("");
  const [formErrors, setFormErrors] = useState([]);
  const [editErrors, setEditErrors] = useState([]);
  const [editSaveNote, setEditSaveNote] = useState("");
  const [dieselIndex, setDieselIndex] = useState([]);
  const [diJahr, setDiJahr] = useState(new Date().getFullYear());
  const [diMonat, setDiMonat] = useState(new Date().getMonth() + 1);
  const [diBetrag, setDiBetrag] = useState("");
  const [confirmDeleteDiesel, setConfirmDeleteDiesel] = useState(null);
  const today = toLocalISODate(new Date());
  const [epJahr, setEpJahr] = useState(isoWeekYear(today));
  const [epKw, setEpKw] = useState(isoWeek(today));
  // Lokaler Entwurf der aktuell angezeigten Einsatzplan-Woche: Eingaben landen
  // erst hier (kein Netzwerk-Call pro Tastendruck) und werden erst beim Klick
  // auf "Speichern" tatsächlich in Supabase geschrieben.
  const [epDraft, setEpDraft] = useState({});
  const [epDirty, setEpDirty] = useState(false);
  const [epSaving, setEpSaving] = useState(false);
  // routecontrol-Abgleich (Tachostände per CAN-Bus, Edge Function routecontrol-sync)
  const [rcSyncing, setRcSyncing] = useState(false);
  const [rcMsg, setRcMsg] = useState(null); // { type: "ok" | "error", text }
  const [rcLast, setRcLast] = useState(null); // letzter Eintrag aus routecontrol_sync_log
  // Export-Tab: nutzt dieselbe Wochenauswahl (epJahr/epKw) wie Einsatzplan/
  // Wochen-Kontrolle. Eigene Lade-/Fehlerzustände je Format, da der Excel-
  // Export asynchron läuft (ExcelJS) und beide unabhängig fehlschlagen können.
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportError, setExportError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [t, f, ep, di, dr, cu, lad] = await Promise.all([
          db.fetchTours(),
          db.fetchFleet(),
          db.fetchEinsatzplan(),
          db.fetchDieselIndex(),
          db.fetchDrivers(),
          db.fetchCustomers(),
          db.fetchLadestellen().catch(() => []),
        ]);
        setTours(t);
        setEinsatz(ep);
        setDieselIndex(di);
        setCustomers(cu);
        setLadestellen(lad);

        // Fuhrpark/Fahrer: wenn in der Datenbank noch nichts steht, mit den
        // vorgegebenen Stammdaten vorbefüllen (statt leer zu starten) - genau
        // wie zuvor im Prototyp, nur dass jetzt echte Zeilen angelegt werden.
        if (f.length > 0) {
          setFleet(f);
        } else {
          setFleet(await db.seedFleet(SEED_FLEET));
        }

        if (dr.length > 0) {
          setDrivers(dr);
        } else {
          setDrivers(await db.seedDrivers(SEED_DRIVERS));
        }
      } catch (e) {
        setStorageError("Daten konnten nicht geladen werden. Bitte Seite neu laden. (" + e.message + ")");
      }
      setLoaded(true);
    })();
  }, []);

  // Entwurf für die Einsatzplan-Woche neu aufbauen, sobald Jahr/KW wechselt
  // oder die Fahrzeugliste sich ändert (neuer LKW in Stammdaten). Bewusst
  // NICHT von `einsatz` abhängig - sonst würde jeder eigene Save mitten in
  // der Bearbeitung den Entwurf zurücksetzen.
  useEffect(() => {
    const initial = {};
    fleet.forEach((f) => {
      const rec = getEinsatz(epJahr, epKw, f.plate);
      initial[f.plate] = {
        fahrer: rec ? rec.fahrer : "",
        status: rec ? rec.status : "Aktiv",
        endKm: rec && rec.endKm !== undefined ? rec.endKm : "",
      };
    });
    setEpDraft(initial);
    setEpDirty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epJahr, epKw, fleet]);

  // Letzten routecontrol-Abgleich laden, sobald der Einsatzplan geöffnet wird.
  useEffect(() => {
    if (tab !== "einsatz") return;
    db.fetchLastRoutecontrolSync().then(setRcLast).catch(() => {});
  }, [tab]);

  // Prüfliste (offene Gutschrift-Differenzen) beim ersten Öffnen des Tabs laden.
  useEffect(() => {
    if (tab === "gutschriften") loadGutschriftReview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  function setEpDraftField(plate, field, value) {
    setEpDraft((d) => ({ ...d, [plate]: { ...d[plate], [field]: value } }));
    setEpDirty(true);
  }

  // Schreibt den kompletten Entwurf der angezeigten Woche in einem Rutsch nach
  // Supabase (alle LKW-Zeilen der Woche, nicht nur die geänderten - das ist
  // unkritisch, weil syncEinsatzplan ohnehin ein Upsert macht und der Entwurf
  // für unangetastete Zeilen exakt dem zuletzt gespeicherten Stand entspricht).
  // Alle anderen Wochen im einsatz-Array bleiben unangetastet.
  async function saveEinsatzWeek() {
    setEpSaving(true);
    setStorageError("");
    // nur LKW, die in dieser Woche im Einsatz sind (wie in der Tabelle angezeigt);
    // vorhandene Einträge anderer LKW derselben Woche bleiben unverändert erhalten
    const wochenFleet = fleetImZeitraum(wocheVon(epJahr, epKw), wocheBis(epJahr, epKw));
    const rows = wochenFleet.map((f) => {
      const draft = epDraft[f.plate] || {};
      return { jahr: epJahr, kw: epKw, lkw: f.plate, fahrer: draft.fahrer || "", status: draft.status || "Aktiv", endKm: draft.endKm };
    });
    const otherWeeks = einsatz.filter((e) => !(e.jahr === epJahr && e.kw === epKw && wochenFleet.some((f) => f.plate === e.lkw)));
    try {
      setEinsatz(await db.syncEinsatzplan([...otherWeeks, ...rows]));
      setEpDirty(false);
    } catch (e) {
      setStorageError("Speichern fehlgeschlagen. Bitte erneut versuchen.");
    } finally {
      setEpSaving(false);
    }
  }

  // Holt die Tachostände der angezeigten Woche aus routecontrol und trägt sie
  // als Ende-KM ein (serverseitig). Danach Einsatzplan neu laden und den
  // Entwurf der Woche mit den frischen Werten neu aufbauen.
  async function syncKmFromRoutecontrol() {
    if (epDirty) {
      setRcMsg({ type: "error", text: "Bitte erst die ungespeicherten Änderungen speichern." });
      return;
    }
    setRcSyncing(true);
    setRcMsg(null);
    try {
      const res = await db.syncRoutecontrolKm(epJahr, epKw);
      const fresh = await db.fetchEinsatzplan();
      setEinsatz(fresh);
      const next = {};
      fleet.forEach((f) => {
        const rec = fresh.find((e) => e.jahr === epJahr && e.kw === epKw && e.lkw === f.plate);
        next[f.plate] = {
          fahrer: rec ? rec.fahrer : "",
          status: rec ? rec.status : "Aktiv",
          endKm: rec && rec.endKm !== undefined ? rec.endKm : "",
        };
      });
      setEpDraft(next);
      setEpDirty(false);
      const erg = (res && res.ergebnis) || [];
      const geaendert = erg.filter((e) => e.aktion === "aktualisiert" || e.aktion === "Zeile angelegt").length;
      const ohneFahrt = erg.filter((e) => String(e.aktion || "").startsWith("keine Fahrten")).length;
      let text = geaendert > 0
        ? `${geaendert} KM-Stand${geaendert === 1 ? "" : "e"} aus routecontrol übernommen.`
        : "Alle KM-Stände sind bereits aktuell.";
      if (ohneFahrt > 0) text += ` ${ohneFahrt} LKW ohne Fahrten in dieser Woche (unverändert).`;
      setRcMsg({ type: "ok", text });
    } catch (e) {
      setRcMsg({ type: "error", text: "routecontrol-Abruf fehlgeschlagen: " + e.message });
    } finally {
      setRcSyncing(false);
      db.fetchLastRoutecontrolSync().then(setRcLast).catch(() => {});
    }
  }

  async function persistTours(next) {
    setStorageError("");
    try {
      setTours(await db.syncTours(tours, next));
      return true;
    } catch (e) {
      setStorageError("Speichern fehlgeschlagen. Bitte Seite neu laden und die letzte Änderung erneut vornehmen.");
      return false;
    }
  }

  function handleImportFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        if (!Array.isArray(parsed)) throw new Error("Keine Liste gefunden");
        setImportPreview(parsed);
        setImportStatus(`${parsed.length} Touren in der Datei gefunden. Prüfen und bestätigen.`);
      } catch (err) {
        setImportStatus("Datei konnte nicht gelesen werden: " + err.message);
        setImportPreview(null);
      }
    };
    reader.readAsText(file);
  }

  async function confirmImport() {
    if (!importPreview) return;
    // Duplikat-Erkennung nur, wenn eine echte Auftrags-Nr. vorhanden ist -
    // sonst wuerden mehrere Touren ohne Nummer am selben Tag/LKW faelschlich
    // als "gleiche Tour" zusammenfallen und verloren gehen.
    // Normalisierung (trim + lowercase) muss zur Prüfung in handleSave passen,
    // sonst würden zwei Schreibweisen derselben Nummer (z.B. "AB-12" vs "ab-12")
    // beim Import nicht als Duplikat erkannt.
    const normKey = (t) => `${t.datum}|${t.lkw}|${(t.auftragsNr || "").trim().toLowerCase()}`;
    const existingKeys = new Set(tours.filter((t) => t.auftragsNr).map(normKey));
    let added = 0, skipped = 0;
    const withIds = [];
    for (const raw of importPreview) {
      if (raw.auftragsNr) {
        const key = normKey(raw);
        if (existingKeys.has(key)) {
          skipped++;
          continue;
        }
        existingKeys.add(key);
      }
      withIds.push({ ...emptyForm, ...raw, id: uid() });
      added++;
    }
    setStorageError("");
    setImportStatus(`Importiere ${added} Touren …`);
    try {
      // Bulk-Insert statt persistTours: bei einem großen Import (hunderte/
      // tausende Zeilen) wäre der zeilenweise Abgleich in persistTours
      // unnötig langsam, da dort ohnehin nur neue Zeilen hinzukommen.
      setTours(await db.insertTours(withIds));
    } catch (e) {
      setImportStatus("Import fehlgeschlagen: " + e.message);
      return;
    }
    setImportStatus(`Import fertig: ${added} neue Touren übernommen, ${skipped} übersprungen (bereits vorhanden - gleiches Datum/LKW/Auftrags-Nr.).`);
    setImportPreview(null);
  }

  async function persistFleet(next) {
    setStorageError("");
    try {
      setFleet(await db.syncFleet(fleet, next));
    } catch (e) {
      setStorageError("Speichern fehlgeschlagen. Bitte Seite neu laden und die letzte Änderung erneut vornehmen.");
    }
  }

  // Start-KM ist eine feste Referenzgröße für die Wochen-KM-Berechnung und soll
  // nicht aus Versehen überschrieben/gelöscht werden können. Deshalb: Anzeige
  // standardmäßig gesperrt (Text), Bearbeiten nur über Stift-Icon, jede
  // tatsächliche Änderung braucht eine explizite Bestätigung und wird mit altem
  // Wert + Datum protokolliert statt still überschrieben zu werden.
  function startEditKm(f) {
    setEditingStartKm(f.plate);
    setEditKmValue(f.startKm === undefined || f.startKm === "" ? "" : f.startKm);
    setEditKmDatum(f.startKmDatum || "");
    setConfirmingKmChange(false);
  }

  function cancelEditKm() {
    setEditingStartKm(null);
    setConfirmingKmChange(false);
  }

  function requestKmSave(f) {
    const changed = String(editKmValue) !== String(f.startKm ?? "") || editKmDatum !== (f.startKmDatum || "");
    if (!changed) {
      cancelEditKm();
      return;
    }
    setConfirmingKmChange(true);
  }

  function confirmKmSave(f) {
    const entry = {
      id: uid(),
      from: f.startKm === undefined ? "" : f.startKm,
      fromDatum: f.startKmDatum || "",
      to: editKmValue,
      toDatum: editKmDatum,
      changedAt: toLocalISODate(new Date()),
    };
    const history = [...(f.startKmHistory || []), entry];
    persistFleet(fleet.map((x) =>
      x.plate === f.plate ? { ...x, startKm: editKmValue, startKmDatum: editKmDatum, startKmHistory: history } : x
    ));
    cancelEditKm();
  }

  async function persistDieselIndex(next) {
    setStorageError("");
    try {
      setDieselIndex(await db.syncDieselIndex(dieselIndex, next));
    } catch (e) {
      setStorageError("Speichern fehlgeschlagen. Bitte Seite neu laden und die letzte Änderung erneut vornehmen.");
    }
  }

  // Jeder Eintrag bleibt erhalten, auch wenn für denselben Monat/Jahr bereits
  // ein Wert existiert - der Nutzer will den Verlauf je Monat lückenlos im
  // Blick behalten, nichts wird beim Speichern stillschweigend überschrieben.
  function addDieselIndex() {
    if (diBetrag === "" || diBetrag === null) return;
    const jahr = Number(diJahr), monat = Number(diMonat);
    persistDieselIndex([...dieselIndex, { id: uid(), jahr, monat, betrag: diBetrag }]);
    setDiBetrag("");
  }

  async function persistDrivers(next) {
    setStorageError("");
    try {
      setDrivers(await db.syncDrivers(drivers, next));
    } catch (e) {
      setStorageError("Speichern fehlgeschlagen. Bitte Seite neu laden und die letzte Änderung erneut vornehmen.");
    }
  }

  function addDriver() {
    const name = newDriverName.trim();
    if (!name) return;
    if (drivers.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
      setNewDriverName("");
      return;
    }
    persistDrivers([...drivers, { id: uid(), name }]);
    setNewDriverName("");
  }

  function getEinsatz(jahr, kw, plate) {
    return einsatz.find((e) => e.jahr === jahr && e.kw === kw && e.lkw === plate);
  }

  function weekKey(jahr, kw) {
    return jahr * 100 + kw;
  }

  // Springt im Einsatzplan um `delta` Wochen (±1) weiter, über ein echtes Datum
  // gerechnet, damit Jahreswechsel und KW52/53 korrekt behandelt werden.
  function shiftWeek(delta) {
    const d = new Date(epJahr, 0, 4); // 4. Januar liegt immer in KW1 des Jahres
    const dayNr = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dayNr + (epKw - 1) * 7 + delta * 7); // Montag der Zielwoche
    const iso = toLocalISODate(d);
    setEpJahr(isoWeekYear(iso));
    setEpKw(isoWeek(iso));
  }

  function computeStartKm(jahr, kw, plate) {
    const key = weekKey(jahr, kw);
    const priorWithEndKm = einsatz
      .filter((e) => e.lkw === plate && e.endKm !== undefined && e.endKm !== "" && weekKey(e.jahr, e.kw) < key)
      .sort((a, b) => weekKey(b.jahr, b.kw) - weekKey(a.jahr, a.kw));
    if (priorWithEndKm.length > 0) return Number(priorWithEndKm[0].endKm);
    const v = fleet.find((f) => f.plate === plate);
    return v && v.startKm !== undefined && v.startKm !== "" ? Number(v.startKm) : null;
  }

  // plz/ort optional: grenzt bei mehrdeutigen Kunden (mehrere Standorte unter
  // demselben Namen) auf einen bestimmten Standort ein, wenn es dafür
  // Treffer gibt - sonst (z. B. Standort unbekannt) bleibt die Suche wie
  // bisher über den Kundennamen allein.
  function lastTourFor(kunde, plz, ort) {
    if (!kunde) return null;
    let matches = tours.filter((t) => (t.kunde || "").toLowerCase() === kunde.toLowerCase());
    if (plz || ort) {
      const narrowed = matches.filter((t) => (!plz || t.plz === plz) && (!ort || t.ort === ort));
      if (narrowed.length > 0) matches = narrowed;
    }
    if (!matches.length) return null;
    return matches.reduce((a, b) => (a.datum > b.datum ? a : b));
  }

  // Ladestelle (Kunde + Ort) und der Maut-Vorschlag dafür: erst die in den
  // Ladestellen hinterlegte Maut, sonst die Maut der letzten Tour; "" wenn
  // nichts bekannt ist.
  function ladestelleFor(kunde, ort) {
    if (!kunde || !ort) return null;
    const k = lsKey(kunde, ort);
    return ladestellen.find((l) => lsKey(l.kunde, l.ort) === k) || null;
  }
  function mautVorschlag(kunde, plz, ort) {
    const l = ladestelleFor(kunde, ort);
    if (l && l.maut !== "" && l.maut !== null) return l.maut;
    const last = lastTourFor(kunde, plz, ort);
    return last && last.maut !== undefined && last.maut !== null ? last.maut : "";
  }

  // Diesel-Index-Betrag für einen bestimmten Monat/Jahr - falls für denselben
  // Monat mehrere Einträge erfasst wurden (bewusst nie überschrieben, siehe
  // addDieselIndex), zählt der zuletzt erfasste (jüngstes created_at).
  function dieselIndexFor(jahr, monat) {
    if (!jahr || !monat) return null;
    const matches = dieselIndex.filter((d) => Number(d.jahr) === Number(jahr) && Number(d.monat) === Number(monat));
    if (!matches.length) return null;
    const latest = matches.reduce((a, b) => (new Date(b.createdAt) > new Date(a.createdAt) ? b : a));
    return Number(latest.betrag);
  }

  // Diesel automatisch aus dem Diesel-Index des Monats/Jahres der Tour
  // berechnen, abgerechnet je angefangene 10 KM (aufgerundet).
  function calcDiesel(km, datum) {
    const k = Number(km);
    if (!k || k <= 0 || !datum) return "";
    const rate = dieselIndexFor(Number(datum.slice(0, 4)), Number(datum.slice(5, 7)));
    if (rate === null) return "";
    const einheiten = Math.ceil(k / 10);
    return Math.round(einheiten * rate * 100) / 100;
  }

  function driverForPlate(plate) {
    const v = fleet.find((f) => f.plate === plate);
    return v ? v.driver : "";
  }

  function driverForWeek(plate, datum) {
    if (!plate) return "";
    if (datum) {
      const jahr = isoWeekYear(datum);
      const kw = isoWeek(datum);
      const rec = getEinsatz(jahr, kw, plate);
      if (rec && rec.fahrer) return rec.fahrer;
    }
    return driverForPlate(plate);
  }

  // autoFillFahrer=true (Standard) überschreibt das Fahrer-Feld mit dem Vorschlag - so
  // wie es in "Neue Tour" gewünscht ist. Beim Bearbeiten einer bestehenden Tour (editForm)
  // wird false übergeben, damit ein bereits eingetragener, ggf. abweichender Fahrer nicht
  // versehentlich überschrieben wird, nur weil Datum oder LKW korrigiert werden.
  function handlePlateChange(plate, setter, current, autoFillFahrer = true) {
    setter({ ...current, lkw: plate, fahrer: autoFillFahrer ? driverForWeek(plate, current.datum) : current.fahrer });
  }

  function handleDatumChange(datum, setter, current, autoFillFahrer = true) {
    // Diesel hängt vom Monat der Tour ab (Diesel-Index) - bei bereits
    // eingetragenem KM wird er hier mit dem neuen Datum neu berechnet.
    const diesel = calcDiesel(current.km, datum);
    setter({
      ...current,
      datum,
      fahrer: autoFillFahrer && current.lkw ? driverForWeek(current.lkw, datum) : current.fahrer,
      ...(diesel !== "" ? { diesel } : {}),
    });
  }

  // --------------------------------------------------- Frachtbrief-Import --
  // Löscht die Amber-Markierung für genau ein Feld, sobald der Disponent es
  // manuell bearbeitet (bestätigt/korrigiert) - die Warnhinweise (Kennzeichen
  // nicht gefunden / Ankunft-Abfahrt) bleiben davon unberührt, bis der Hinweis
  // insgesamt ausgeblendet oder die Tour gespeichert wird.
  function clearFbFlag(key) {
    setFbInfo((info) => {
      if (!info) return info;
      const filled = info.filled.filter((k) => k !== key);
      const unsure = new Set(info.unsure);
      unsure.delete(key);
      return { ...info, filled, unsure };
    });
  }

  // Liest eine Datei als base64 (ohne den "data:...;base64," Präfix) - Basis
  // für die Übergabe an die Edge Function, die keinen Data-URL-Präfix erwartet.
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        const idx = result.indexOf(",");
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(new Error("Datei konnte nicht gelesen werden."));
      reader.readAsDataURL(file);
    });
  }

  // Überträgt die von der KI erkannten Werte ins "Neue Tour"-Formular. Nur
  // tatsächlich erkannte (nicht-leere) Felder werden übernommen, damit ein
  // bereits von Hand eingetragener Wert nicht versehentlich geleert wird.
  // Kennzeichen wird gegen die Stammdaten geprüft (siehe matchFleetPlate) -
  // ohne Treffer bleibt das LKW-Feld unverändert und es gibt eine Warnung
  // statt eines geratenen Werts.
  // baseForm: Ausgangsformular (Standard: aktuelles Formular). quelle: bei
  // Briefen aus der Fahrer-App { fahrer, lkw } des sendenden Fahrers - der
  // Fahrer ist damit sicher bekannt, der LKW (Einsatzplan) dient als Ersatz,
  // falls das Kennzeichen auf dem Papier nicht lesbar ist.
  function applyFrachtbriefData(extracted, baseForm = form, quelle = null) {
    const unsure = new Set(extracted.unsichereFelder || []);
    const filled = [];
    const next = { ...baseForm };

    const setField = (key, value) => {
      if (value === undefined || value === null || value === "") return;
      next[key] = value;
      filled.push(key);
    };

    const datum = parseFrachtbriefDatum(extracted.datum);
    if (datum) setField("datum", datum);

    let lkwWarn = null;
    if (extracted.lkw) {
      const match = matchFleetPlate(extracted.lkw, fleet);
      if (match) {
        setField("lkw", match.plate);
        const fahrer = driverForWeek(match.plate, datum || next.datum);
        if (fahrer) setField("fahrer", fahrer);
        if (match.fuzzy) {
          unsure.add("lkw");
          lkwWarn = `Kennzeichen "${extracted.lkw}" gelesen - nächstliegender Fuhrpark-LKW "${match.plate}" gewählt (eine Stelle abweichend), bitte prüfen.`;
        }
      } else {
        lkwWarn = `Kennzeichen "${extracted.lkw}" wurde nicht in den Stammdaten gefunden - bitte LKW manuell auswählen.`;
      }
    } else {
      // Bisher blieb das hier still, wenn die KI gar kein Kennzeichen zurückgegeben
      // hat (z. B. weil es nur handschriftlich und ohne eigenes Feldlabel auf dem
      // Dokument stand) - wirkte dann so, als wäre alles erkannt worden.
      lkwWarn = "Kennzeichen wurde auf dem Dokument nicht gefunden - bitte LKW manuell auswählen.";
    }
    if (quelle) {
      if (!next.lkw && quelle.lkw && fleet.some((f) => f.plate === quelle.lkw)) {
        setField("lkw", quelle.lkw);
        unsure.add("lkw");
        lkwWarn = `Kennzeichen auf dem Papier nicht erkannt - LKW "${quelle.lkw}" aus dem Einsatzplan von ${quelle.fahrer} übernommen, bitte prüfen.`;
      }
      if (quelle.fahrer && drivers.some((d) => d.name === quelle.fahrer)) setField("fahrer", quelle.fahrer);
    }

    setField("auftragsNr", extracted.auftragsNr);
    if (extracted.containerNr) setField("containerNr", normalizeContainerNr(extracted.containerNr));

    // Zuerst gegen die bekannten Kunden abgleichen (trifft den im Team
    // tatsächlich verwendeten Namen zuverlässiger als reines Abschneiden von
    // Rechtsform-Zusätzen) - erst wenn kein bekannter Kunde als Präfix passt,
    // auf die Suffix-Heuristik zurückfallen (z.B. bei neuen Kunden).
    const kundeKurz = matchKnownCustomerName(extracted.kunde, customerOptions) || shortenKundeName(extracted.kunde);
    setField("kunde", kundeKurz);

    // Bei Kunden mit mehreren bekannten Standorten (z. B. "Pollmeier") anhand
    // der erfassten km den passenden Standort wählen, statt der ggf. falschen
    // oder fehlenden PLZ/Ort-Erkennung zu vertrauen.
    let locationNote = null;
    const locMatch = findCustomerLocationByKm(kundeKurz, extracted.km, tours);
    if (locMatch) {
      setField("plz", locMatch.plz);
      setField("ort", locMatch.ort);
      unsure.add("plz");
      unsure.add("ort");
      locationNote = `Mehrere Standorte für "${kundeKurz}" bekannt - anhand der km automatisch "${locMatch.ort}" gewählt (bisher ⌀ ${Math.round(locMatch.avgKm)} km).`;
    } else {
      setField("plz", extracted.plz);
      setField("ort", extracted.ort);
    }

    const ankunft = parseFrachtbriefZeit(extracted.ankunft);
    if (ankunft) setField("ankunft", ankunft);
    else if (extracted.ankunft) unsure.add("ankunft");
    const abfahrt = parseFrachtbriefZeit(extracted.abfahrt);
    if (abfahrt) setField("abfahrt", abfahrt);
    else if (extracted.abfahrt) unsure.add("abfahrt");

    // Gefahrgut/ADR/UN-Nr.-Vermerk auf dem Dokument -> ADR-Kostenfeld auf den
    // pauschalen Betrag setzen (amber markiert, da ein abgeleiteter Wert statt
    // eines direkt abgelesenen).
    if (extracted.gefahrgutErkannt) {
      setField("adr", "10");
      unsure.add("adr");
    }

    if (extracted.km) {
      setField("km", extracted.km);
      const fracht = calcFracht(extracted.km);
      const diesel = calcDiesel(extracted.km, datum || next.datum);
      if (fracht !== "") next.fracht = fracht;
      if (diesel !== "") next.diesel = diesel;
    }

    // Maut steht auf dem Frachtbrief meist nicht lesbar/gar nicht drauf -
    // deshalb wie im manuellen Formular aus der letzten Tour desselben
    // Kunden/Standorts übernehmen, hier aber direkt einfügen statt nur als
    // Vorschlagstext anzuzeigen (amber markiert, da eine Schätzung).
    const mautVor = mautVorschlag(kundeKurz, next.plz, next.ort);
    if (mautVor !== "") {
      setField("maut", mautVor);
      unsure.add("maut");
    }

    // Ankunft liegt immer vor Abfahrt - kommt die Erkennung in der falschen
    // Reihenfolge heraus, wurden die beiden Uhrzeiten vermutlich vertauscht
    // gelesen (z.B. Abfahrt stand näher an der vorgesehenen Ankunft-Zeile).
    // Automatisch tauschen statt nur zu warnen, beide Felder amber markieren.
    let timeWarn = null;
    if (next.ankunft && next.abfahrt && next.ankunft > next.abfahrt) {
      const tmp = next.ankunft;
      next.ankunft = next.abfahrt;
      next.abfahrt = tmp;
      unsure.add("ankunft");
      unsure.add("abfahrt");
      timeWarn = "Ankunft/Abfahrt wurden vertauscht erkannt und automatisch korrigiert - bitte kurz prüfen.";
    } else if (next.ankunft && next.abfahrt && next.ankunft === next.abfahrt) {
      unsure.add("ankunft");
      unsure.add("abfahrt");
      timeWarn = "Ankunft und Abfahrt sind identisch - bitte Uhrzeiten prüfen.";
    }

    setForm(next);
    setFormErrors(formErrors.filter((k) => !filled.includes(k)));
    setFbInfo({ filled, unsure, lkwWarn, timeWarn, locationNote });
  }

  // "Tour anlegen" im Frachtbrief-Eingang: Neue Tour mit den ausgelesenen
  // Daten öffnen. Gespeichert wird weiterhin erst nach Prüfung von Hand.
  function startTourFromEingang(row) {
    setTourStarted(true);
    setFbError("");
    setDupWarning(null);
    setKundeFillNote(null);
    // "Tour gespeichert." stehen lassen, wenn danach automatisch der nächste Brief kommt
    setSaveNote((n) => (n === "Tour gespeichert." ? n : ""));
    setFormErrors([]);
    setEingangRow(row);
    if (row.extraktion) {
      applyFrachtbriefData(row.extraktion, emptyForm, { fahrer: row.fahrer, lkw: row.lkw });
    } else {
      const f = { ...emptyForm };
      if (drivers.some((d) => d.name === row.fahrer)) f.fahrer = row.fahrer;
      if (row.lkw && fleet.some((x) => x.plate === row.lkw)) f.lkw = row.lkw;
      setForm(f);
      setFbInfo(null);
      setFbError("Dieser Frachtbrief wurde nicht automatisch ausgelesen - bitte Felder von Hand ausfüllen (Original rechts ansehen).");
    }
  }

  async function openEingangPdf() {
    if (!eingangRow) return;
    const { data } = await supabase.storage.from("frachtbriefe").createSignedUrl(eingangRow.datei_pfad, 3600);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }

  async function handleFrachtbriefUpload(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = ""; // erlaubt erneuten Upload derselben/einer gleichnamigen Datei
    if (!file) return;
    setTourStarted(true); // Upload startet die Erfassung automatisch
    setEingangRow(null);
    // Im Frachtbrief-Eingang wird die Datei zusätzlich abgelegt: erscheint dann
    // in der Liste + Vorschau und wird beim Speichern mit der Tour verknüpft.
    const imEingang = tab === "eingang";

    const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
    if (!ALLOWED_TYPES.includes(file.type)) {
      setFbError("Nicht unterstütztes Dateiformat. Bitte PDF oder Foto (JPEG/PNG/HEIC) hochladen.");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setFbError("Datei ist zu groß (max. 15 MB).");
      return;
    }

    setFbLoading(true);
    setFbError("");
    setFbInfo(null);
    let eingang = null;
    try {
      if (imEingang) {
        eingang = await db.frachtbriefImBueroAblegen(file);
        setEingangRow(eingang);
        setEingangReload((x) => x + 1); // Liste + Vorschau sofort zeigen
      }
      const fileBase64 = await fileToBase64(file);
      // Bekannte Kennzeichen aus den Stammdaten mitschicken, damit die KI das
      // handschriftliche Kennzeichen gegen die tatsächlich existierenden LKW
      // abgleichen kann, statt es rein aus der Handschrift zu erraten - bei
      // einem kleinen, festen Fuhrpark deutlich zuverlässiger als freie OCR.
      const knownPlates = fleet.map((f) => f.plate).filter(Boolean);
      const extracted = await db.extractFrachtbrief(fileBase64, file.type, knownPlates);
      // im Eingang mit leerer Maske starten (nicht mit Resten eines anderen Briefs)
      applyFrachtbriefData(extracted, imEingang ? emptyForm : form);
      if (eingang) {
        await db.eingangAusleseSpeichern(eingang.id, extracted);
        setEingangReload((x) => x + 1);
      }
    } catch (err) {
      setFbError(err.message || "Frachtbrief konnte nicht ausgelesen werden.");
      if (eingang) { db.eingangAusleseSpeichern(eingang.id, null, err.message || "Fehler"); setEingangReload((x) => x + 1); }
    } finally {
      setFbLoading(false);
    }
  }

  // --------------------------------------------------- Gutschriften-Abgleich --
  async function loadGutschriftReview() {
    setGsReviewLoading(true);
    setGsReviewError("");
    try {
      setGsReview(await db.fetchOffeneGutschriftPositionen());
    } catch (err) {
      setGsReviewError(err.message || "Prüfliste konnte nicht geladen werden.");
    } finally {
      setGsReviewLoading(false);
    }
  }

  async function handleGutschriftUpload(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (file.type !== "application/pdf") {
      setGsError("Bitte eine PDF-Datei hochladen.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setGsError("Datei ist zu groß (max. 20 MB).");
      return;
    }

    setGsLoading(true);
    setGsError("");
    setGsPreview(null);
    setGsResult(null);
    try {
      const parsed = await parseGutschriftPdf(file);
      const abgeglichen = await db.matchGutschriftPositionen(parsed.positionen);
      setGsPreview({ meta: parsed, positionen: abgeglichen });
    } catch (err) {
      setGsError(err.message || "Gutschrift konnte nicht ausgelesen werden.");
    } finally {
      setGsLoading(false);
    }
  }

  async function handleGutschriftApply() {
    if (!gsPreview) return;
    setGsApplying(true);
    setGsError("");
    try {
      let hochgeladenVon = "";
      try {
        const { data } = await supabase.auth.getUser();
        hochgeladenVon = data?.user?.email || "";
      } catch { /* Login-Info nicht kriegsentscheidend - notfalls leer lassen */ }

      const meta = {
        dateiname: gsPreview.meta.dateiname,
        belegNr: gsPreview.meta.belegNr,
        rgDatum: gsPreview.meta.rgDatum,
        dokumentSumme: gsPreview.meta.dokumentSumme,
        hochgeladenVon,
      };
      const freshTours = await db.applyGutschriftImport(meta, gsPreview.positionen);
      setTours(freshTours);
      setGsResult({
        anzahl: gsPreview.positionen.length,
        abgerechnet: gsPreview.positionen.filter((p) => p.status === "abgerechnet" || p.status === "teilabgerechnet").length,
        differenz: gsPreview.positionen.filter((p) => p.status === "differenz").length,
        mehrdeutig: gsPreview.positionen.filter((p) => p.status === "mehrdeutig").length,
        nichtGefunden: gsPreview.positionen.filter((p) => p.status === "nicht_gefunden").length,
      });
      setGsPreview(null);
      loadGutschriftReview();
    } catch (err) {
      setGsError(err.message || "Gutschrift konnte nicht übernommen werden.");
    } finally {
      setGsApplying(false);
    }
  }

  // Öffnet die zur Vorschau-Zeile (vor "Übernehmen") gefundene Tour im normalen
  // Bearbeiten-Modal. Nach dem Speichern wird die Vorschau neu abgeglichen
  // (refreshGsPreview), damit Betrag/Differenz/Status aktuell bleiben.
  function openEditFromPreview(p) {
    if (!p.tourId) return;
    const tour = tours.find((t) => t.id === p.tourId);
    if (!tour) {
      setGsError("Tour nicht gefunden (evtl. inzwischen gelöscht) - bitte über Suche prüfen.");
      return;
    }
    openEdit(tour);
    setEditGsVergleich({ orderNr: p.orderNr, betrag: p.betrag, zeilen: p.zeilen, belegNr: gsPreview?.meta?.belegNr });
  }

  // Gleicht die Positionen der Gutschrift-Vorschau erneut gegen die aktuellen
  // Touren ab (z. B. nach einer Korrektur über das Bearbeiten-Fenster).
  async function refreshGsPreview() {
    if (!gsPreview) return;
    try {
      // Manuell zugewiesene Positionen bleiben unverändert stehen, nur der Rest
      // wird neu abgeglichen.
      const auto = gsPreview.positionen.filter((p) => !p.manuell);
      const matched = await db.matchGutschriftPositionen(auto);
      let k = 0;
      const merged = gsPreview.positionen.map((p) => (p.manuell ? p : matched[k++]));
      setGsPreview((prev) => (prev ? { ...prev, positionen: merged } : prev));
    } catch { /* Vorschau bleibt dann einfach auf altem Stand */ }
  }

  // ------------------------------------------ Manuelle Zuweisung von Touren --
  // Vorbelegung bei mehreren offenen Touren mit derselben Auftrags-Nr.: passt
  // ihre Summe genau zum Gutschrift-Betrag (typischer Fall: Contargo rechnet
  // sie als eine Position ab), sind alle schon angehakt - der Nutzer
  // bestätigt nur noch. Sonst ist nichts vorausgewählt.
  function vorbelegungFuer(orderNr, betrag, nacherfassung = false) {
    // Nacherfassung: auch abgerechnete Touren ohne Gutschrift-Nr. sind Kandidaten.
    const kandidaten = tours.filter((t) => t.auftragsNr === orderNr &&
      (nacherfassung ? (t.status === "Teilabgerechnet" || !t.gutschriftNr) : t.status !== "Abgerechnet"));
    if (kandidaten.length === 0) return [];
    const sum = Math.round(kandidaten.reduce((s, t) => s + offenBetrag(t), 0) * 100) / 100;
    return Math.abs(sum - (Number(betrag) || 0)) <= 0.01 ? kandidaten.map((t) => t.id) : [];
  }

  function openZuweisenPreview(p, index) {
    const vorbelegt = p.tourIds && p.tourIds.length ? p.tourIds
      : p.tourId ? [p.tourId] : vorbelegungFuer(p.orderNr, p.betrag);
    const belegtIds = gsPreview.positionen.flatMap((q, i) => (i === index ? [] : (q.tourIds && q.tourIds.length ? q.tourIds : q.tourId ? [q.tourId] : [])));
    setGsZuweisen({
      quelle: "preview", index, vorbelegt, belegtIds,
      position: { ...p, belegNr: gsPreview.meta.belegNr },
    });
  }

  function openZuweisenReview(r) {
    const nacherfassung = !!r.gutschrift_imports?.nacherfassung;
    const vorbelegt = r.tour_ids && r.tour_ids.length ? r.tour_ids
      : r.tour_id ? [r.tour_id] : vorbelegungFuer(r.order_nr, r.betrag_gutschrift, nacherfassung);
    setGsZuweisen({
      quelle: "review", id: r.id, vorbelegt, belegtIds: [], nacherfassung,
      position: {
        orderNr: r.order_nr, kunde: r.kunde_gutschrift, betrag: r.betrag_gutschrift,
        zeilen: r.zeilen, gestellungsdatum: r.gestellungsdatum, belegNr: r.gutschrift_imports?.beleg_nr,
      },
    });
  }

  async function confirmZuweisen({ tourIds, zuordnung, teil, betragTour, offen, nurZuordnen }) {
    const z = gsZuweisen;
    if (!z) return;
    if (z.quelle === "preview") {
      setGsPreview((prev) => {
        if (!prev) return prev;
        const positionen = prev.positionen.map((p, i) => (i !== z.index ? p : {
          ...p,
          // nurZuordnen: Differenz bleibt bestehen -> Position wird als
          // "differenz" (mit verknüpfter Tour) übernommen, nichts abgerechnet.
          status: nurZuordnen ? "differenz" : teil ? "teilabgerechnet" : "abgerechnet",
          manuell: true,
          tourIds,
          zuordnung,
          offen,
          tourId: tourIds.length === 1 ? tourIds[0] : null,
          betragTour,
          differenz: Math.round(((Number(p.betrag) || 0) - betragTour) * 100) / 100,
          kandidatenAnzahl: tourIds.length,
        }));
        return { ...prev, positionen };
      });
    } else {
      if (nurZuordnen) {
        setGsReview(await db.verknuepfenGutschriftPosition(z.id, tourIds));
      } else {
        const { touren, review } = await db.zuweisenGutschriftPosition(z.id, zuordnung);
        setTours(touren);
        setGsReview(review);
      }
    }
    setGsZuweisen(null);
  }

  // Hebt eine manuelle Zuweisung in der Vorschau wieder auf (Position wird
  // erneut automatisch abgeglichen).
  async function undoZuweisenPreview(index) {
    const p = gsPreview?.positionen[index];
    if (!p) return;
    // eslint-disable-next-line no-unused-vars
    const { manuell, tourIds, zuordnung, offen, ...rest } = p;
    try {
      const [neu] = await db.matchGutschriftPositionen([rest]);
      setGsPreview((prev) => (prev ? { ...prev, positionen: prev.positionen.map((q, i) => (i === index ? neu : q)) } : prev));
    } catch (err) {
      setGsError(err.message || "Zuweisung konnte nicht aufgehoben werden.");
    }
  }

  async function handleGutschriftErledigt(id) {
    try {
      setGsReview(await db.markGutschriftPositionErledigt(id));
    } catch (err) {
      setGsReviewError(err.message || "Konnte nicht als erledigt markiert werden.");
    }
  }

  // Öffnet die zur Prüflisten-Zeile verknüpfte Tour im normalen Bearbeiten-Modal
  // (gleiche openEdit()-Funktion wie überall sonst in der App). Nur möglich, wenn
  // die Zeile eindeutig genau einer Tour zugeordnet ist (status "differenz") -
  // bei "mehrdeutig"/"nicht_gefunden" gibt es keine einzelne Tour zum Öffnen.
  // Merkt sich die Prüflisten-Zeile (editFromGutschriftId), damit saveEdit()
  // sie beim Speichern automatisch als erledigt markieren kann.
  function openEditFromGutschrift(r) {
    if (!r.tour_id) return;
    const tour = tours.find((t) => t.id === r.tour_id);
    if (!tour) {
      setGsReviewError("Tour nicht gefunden (evtl. inzwischen gelöscht) - bitte über Suche prüfen.");
      return;
    }
    openEdit(tour);
    setEditFromGutschriftId(r.id);
    setEditGsVergleich({
      positionId: r.id, orderNr: r.order_nr, betrag: r.betrag_gutschrift, zeilen: r.zeilen,
      belegNr: r.gutschrift_imports?.beleg_nr,
    });
  }

  function doSaveTour() {
    // Status kommt jetzt aus dem Formular (Pflichtfeld) statt fest auf "Offen".
    const rec = form.andererAuftraggeber ? clearLockedFields({ ...form, id: uid() }) : { ...form, id: uid() };
    persistTours([rec, ...tours]).then((ok) => {
      // Kam die Tour aus dem Frachtbrief-Eingang: Brief erledigen + verknüpfen
      if (ok && eingangRow) {
        supabase.from("frachtbrief_eingang")
          .update({ status: "erledigt", tour_id: rec.id, erledigt_at: new Date().toISOString() })
          .eq("id", eingangRow.id)
          .then(() => { setEingangNeu((n) => Math.max(0, n - 1)); setEingangReload((x) => x + 1); });
      }
      setEingangRow(null);
    });
    setForm(emptyForm);
    setTourStarted(false);
    setFormErrors([]);
    setDupWarning(null);
    setFbInfo(null);
    setFbError("");
    setSaveNote("Tour gespeichert.");
    setTimeout(() => setSaveNote(""), 2500);
  }

  // Setzt das "Neue Tour"-Formular zurück, ohne zu speichern (z. B. nach
  // einem versehentlichen Frachtbrief-Upload oder falscher Eingabe).
  function handleCancelNewTour() {
    setEingangRow(null);
    setForm(emptyForm);
    setTourStarted(false);
    setFormErrors([]);
    setDupWarning(null);
    setFbInfo(null);
    setFbError("");
    setSaveNote("");
  }

  function handleSave() {
    const missing = getMissingFields(form);
    if (missing.length > 0) {
      setFormErrors(missing);
      setSaveNote(`Bitte noch ausfüllen: ${missingLabel(missing)}`);
      return;
    }
    setFormErrors([]);
    if (form.auftragsNr) {
      const matches = tours.filter(
        (t) => t.auftragsNr && t.auftragsNr.trim().toLowerCase() === form.auftragsNr.trim().toLowerCase()
      );
      if (matches.length > 0) {
        setDupWarning(matches);
        return;
      }
    }
    doSaveTour();
  }

  function openEdit(t) {
    setEditId(t.id);
    setEditForm({ ...t });
    setEditFromGutschriftId(null);
    setEditGsVergleich(null);
    setGsAusbuchenOffen(false);
    setGsAusbuchenNotiz("");
    setConfirmDelete(false);
    setEditErrors([]);
    setEditSaveNote("");
  }

  function editFromWarning(t) {
    setDupWarning(null);
    openEdit(t);
  }

  function saveEdit() {
    const missing = getMissingFields(editForm);
    if (missing.length > 0) {
      setEditErrors(missing);
      setEditSaveNote(`Bitte noch ausfüllen: ${missingLabel(missing)}`);
      return;
    }
    setEditErrors([]);
    setEditSaveNote("");
    const toSave = editForm.andererAuftraggeber ? clearLockedFields(editForm) : { ...editForm };
    const saving = persistTours(tours.map((t) => (t.id === editId ? toSave : t)));
    if (gsPreview) saving.then(refreshGsPreview);
    // Aus der Prüfliste geöffnet und nur gespeichert: Zeile bleibt offen, ihre
    // Beträge (Tour/Differenz) werden aktualisiert. Abrechnen läuft nur über
    // die Gutschrift-Knöpfe unten im Fenster (gsAbschliessen).
    if (editFromGutschriftId) {
      const posId = editFromGutschriftId;
      saving.then((ok) => {
        if (ok === false) return;
        db.verknuepfenGutschriftPosition(posId, [toSave.id]).then(setGsReview).catch(() => {});
      });
      setEditFromGutschriftId(null);
    }
    setEditGsVergleich(null);
    setEditId(null);
    setEditForm(null);
  }

  // Abschluss einer Prüflisten-Position aus dem Bearbeiten-Fenster:
  //   "abrechnen"  - Gutschrift-Betrag buchen (Summe passt oder GS zahlt mehr)
  //   "teil"       - Teilgutschrift buchen, Rest je Kostenart bleibt offen
  //   "ausbuchen"  - Gutschrift buchen + Differenz mit Begründung ausbuchen
  // Die Tour wird zuerst gespeichert, dann gebucht. Status ergibt sich in der
  // Datenbank automatisch aus den Buchungen.
  async function gsAbschliessen(aktion) {
    const v = editGsVergleich;
    if (!v?.positionId) return;
    const missing = getMissingFields(editForm);
    if (missing.length > 0) {
      setEditErrors(missing);
      setEditSaveNote(`Bitte noch ausfüllen: ${missingLabel(missing)}`);
      return;
    }
    if (aktion === "ausbuchen" && !gsAusbuchenNotiz.trim()) {
      setEditSaveNote("Bitte einen Grund für das Ausbuchen der Differenz angeben.");
      return;
    }
    const toSave = editForm.andererAuftraggeber ? clearLockedFields(editForm) : { ...editForm };
    const betragGs = r2(v.betrag);
    const offen = offenBetrag(toSave);
    const rest = r2(offen - betragGs); // > 0: Gutschrift zahlt weniger
    const eintrag = { tourId: toSave.id, betrag: betragGs, betragTour: offen, teil: false };
    if (aktion === "teil") {
      eintrag.teil = true;
      eintrag.offenFelder = fehlendeFelder(feldVergleich(offenFelder(toSave), felderAusZeilen(v.zeilen)), rest);
    } else if (aktion === "ausbuchen" && rest > 0.01) {
      eintrag.ausbuchen = rest;
      eintrag.notiz = gsAusbuchenNotiz.trim();
    }
    setGsBusy(true);
    setEditSaveNote("");
    const ok = await persistTours(tours.map((t) => (t.id === editId ? toSave : t)));
    if (ok === false) { setGsBusy(false); return; }
    try {
      const { touren, review } = await db.zuweisenGutschriftPosition(v.positionId, [eintrag]);
      setTours(touren);
      setGsReview(review);
      setEditFromGutschriftId(null);
      setEditGsVergleich(null);
      setEditId(null);
      setEditForm(null);
    } catch (err) {
      setEditSaveNote(err.message || "Buchen fehlgeschlagen.");
    } finally {
      setGsBusy(false);
    }
  }

  // Nimmt eine Gutschrift-Buchung zurück (bei Positionen: alle Buchungen der
  // Position; sie erscheint dann wieder in der Prüfliste).
  async function gsBuchungRueckgaengig(buchung) {
    const gesperrtHinweis = tourGesperrt(editForm)
      ? "ACHTUNG: Die Tour ist vollständig abgerechnet und gesperrt. Durch das Zurücknehmen wird sie entsperrt.\n\n"
      : "";
    const text = gesperrtHinweis + (buchung.position_id
      ? `Buchung der Gutschrift ${buchung.gutschrift_nr || ""} zurücknehmen? Die Position erscheint wieder in der Prüfliste, der Tourstatus wird neu berechnet.`
      : "Diese Buchung zurücknehmen? Der Tourstatus wird neu berechnet.");
    if (!window.confirm(text)) return;
    try {
      const { touren, review } = await db.rueckgaengigGutschriftBuchung(buchung.id);
      setTours(touren);
      setGsReview(review);
      const neu = touren.find((t) => t.id === editId);
      if (neu) setEditForm({ ...neu });
      setEditGsHistory(await db.fetchTourGutschriften(editId));
    } catch (err) {
      setEditSaveNote(err.message || "Zurücknehmen fehlgeschlagen.");
    }
  }

  function deleteTour(id) {
    const deleting = persistTours(tours.filter((t) => t.id !== id));
    if (gsPreview) deleting.then(refreshGsPreview);
    setEditId(null);
    setEditForm(null);
    setEditFromGutschriftId(null);
    setConfirmDelete(false);
  }

  // Schnellauswahl "Status ändern" in der Suche: ändert nur den Status,
  // ohne das Bearbeiten-Fenster zu öffnen.
  function quickChangeStatus(id, status) {
    persistTours(tours.map((t) => (t.id === id ? { ...t, status } : t)));
    setQuickStatusId(null);
  }

  const searchResults = useMemo(() => {
    const hasAny = Object.values(search).some(Boolean);
    if (!hasAny) return [];
    return tours.filter((t) => {
      if (search.nr && !(t.auftragsNr || "").toLowerCase().includes(search.nr.toLowerCase())) return false;
      if (search.containerNr && !(t.containerNr || "").toLowerCase().includes(search.containerNr.toLowerCase())) return false;
      if (search.kunde && !(t.kunde || "").toLowerCase().includes(search.kunde.toLowerCase())) return false;
      if (search.plz && !(t.plz || "").includes(search.plz)) return false;
      if (search.ort && !(t.ort || "").toLowerCase().includes(search.ort.toLowerCase())) return false;
      if (search.lkw && t.lkw !== search.lkw) return false;
      if (search.status && t.status !== search.status) return false;
      return true;
    });
  }, [tours, search]);

  // Reklamationen-Seite: alle noch nicht abgerechneten Touren (Offen + Reklamiert),
  // sortiert nach Datum. Sobald der Status auf "Abgerechnet" gesetzt wird (z.B. über
  // Suche -> Bearbeiten), fällt die Tour automatisch aus dieser Liste heraus.
  const reklamationTours = useMemo(() => {
    return tours
      .filter((t) => t.status === "Offen" || t.status === "Reklamiert" || t.status === "Teilabgerechnet")
      .slice()
      .sort((a, b) => (a.datum || "").localeCompare(b.datum || ""));
  }, [tours]);

  // Mini-Dashboard oben in Reklamationen: Anzahl + Summe je Status.
  const reklamationStats = useMemo(() => {
    const build = (status) => {
      const matches = tours.filter((t) => t.status === status);
      // Teilabgerechnet: nur der noch offene Betrag zählt.
      return { anzahl: matches.length, summe: matches.reduce((s, t) => s + offenBetrag(t), 0) };
    };
    return { offen: build("Offen"), reklamiert: build("Reklamiert"), teil: build("Teilabgerechnet") };
  }, [tours]);

  // Touren-Tab: Liste inkl. Monatsfilter, neueste zuerst.
  const tourenList = useMemo(() => {
    const f = tourenFilter;
    const kundeQ = f.kunde.trim().toLowerCase();
    return tours
      .filter((t) => {
        if (tourenMonat !== "ALLE" && Number((t.datum || "").slice(5, 7)) !== Number(tourenMonat)) return false;
        if (f.von && (!t.datum || t.datum < f.von)) return false;
        if (f.bis && (!t.datum || t.datum > f.bis)) return false;
        if (f.kw !== "ALLE" && `${isoWeekYear(t.datum)}-${isoWeek(t.datum)}` !== f.kw) return false;
        if (kundeQ && !(t.kunde || "").toLowerCase().includes(kundeQ)) return false;
        if (f.lkw !== "ALLE" && t.lkw !== f.lkw) return false;
        if (f.status !== "ALLE" && t.status !== f.status) return false;
        if (f.fahrer !== "ALLE" && t.fahrer !== f.fahrer) return false;
        return true;
      })
      .slice()
      .sort((a, b) => (b.datum || "").localeCompare(a.datum || ""));
  }, [tours, tourenMonat, tourenFilter]);

  const tourenFilterAktiv = tourenMonat !== "ALLE" || JSON.stringify(tourenFilter) !== JSON.stringify(TOUREN_FILTER_LEER);
  const tourenSumme = useMemo(() => tourenList.reduce((s, t) => s + gesamt(t), 0), [tourenList]);
  // KW-Auswahl: nur Kalenderwochen, in denen Touren existieren (neueste zuerst);
  // mit Jahr, sobald Touren aus mehreren Jahren vorliegen.
  const tourenKwOptions = useMemo(() => {
    const m = new Map();
    tours.forEach((t) => {
      if (!t.datum) return;
      const j = isoWeekYear(t.datum), w = isoWeek(t.datum);
      m.set(`${j}-${w}`, { j, w });
    });
    const mehrereJahre = new Set(Array.from(m.values()).map((x) => x.j)).size > 1;
    return Array.from(m.entries())
      .sort((a, b) => b[1].j - a[1].j || b[1].w - a[1].w)
      .map(([value, x]) => ({ value, label: mehrereJahre ? `KW ${x.w} / ${x.j}` : `KW ${x.w}` }));
  }, [tours]);

  const years = useMemo(() => {
    const s = new Set(tours.map((t) => (t.datum || "").slice(0, 4)).filter(Boolean));
    return Array.from(s).sort();
  }, [tours]);


  const allDrivers = useMemo(() => {
    const s = new Set();
    drivers.forEach((d) => d.name && s.add(d.name));
    fleet.forEach((f) => f.driver && s.add(f.driver));
    einsatz.forEach((e) => e.fahrer && s.add(e.fahrer));
    tours.forEach((t) => t.fahrer && s.add(t.fahrer));
    return Array.from(s).sort();
  }, [drivers, fleet, einsatz, tours]);

  // Fahrer-Auswahl in Einsatzplan, Neue Tour und beim Bearbeiten kommt bewusst
  // NUR aus der Stammdaten-Fahrerliste (nicht aus allDrivers) - kein freies
  // Eintippen mehr, damit Namen konsistent bleiben (z.B. für das Fahrer-Ranking).
  const driverOptions = useMemo(() => {
    return drivers.map((d) => d.name).sort((a, b) => a.localeCompare(b));
  }, [drivers]);
  // Fahrer, die im Zeitraum [von, bis] beschäftigt waren (Eintritt/Austritt aus den
  // Stammdaten; ohne Datum = immer). Der aktuell gewählte Wert bleibt immer wählbar.
  function fahrerOptionenFuer(von, bis, aktuell) {
    const v = von || toLocalISODate(new Date()), b = bis || v;
    const namen = drivers.filter((d) => (!d.eintritt || d.eintritt <= b) && (!d.austritt || d.austritt >= v)).map((d) => d.name);
    if (aktuell && !namen.includes(aktuell)) namen.push(aktuell);
    return namen.sort((x, y) => x.localeCompare(y));
  }
  // LKW, die im Zeitraum [von, bis] im Einsatz waren (Einsatz von/bis aus den
  // Stammdaten; ohne Datum = immer). Der aktuell gewählte Wert bleibt immer wählbar.
  function fleetImZeitraum(von, bis, aktuell) {
    const v = von || toLocalISODate(new Date()), b = bis || v;
    return fleet.filter((f) => f.plate === aktuell || ((!f.einsatzVon || f.einsatzVon <= b) && (!f.einsatzBis || f.einsatzBis >= v)));
  }
  const wocheVon = (j, k) => toLocalISODate(isoWeekMonday(j, k));
  const wocheBis = (j, k) => toLocalISODate(new Date(isoWeekMonday(j, k).getTime() + 6 * 86400000));
  async function fahrerDatumAendern(d, patch) {
    setStorageError("");
    try {
      await db.updateDriver(d.id, patch);
      setDrivers((ds) => ds.map((x) => (x.id === d.id ? { ...x, ...patch } : x)));
    } catch (e) {
      setStorageError("Speichern fehlgeschlagen: " + (e.message || e));
    }
  }

  // Einsatzplan frühere Wochen: alle Wochen, für die schon mindestens ein
  // Eintrag existiert (für den Schnellsprung-Dropdown), sowie eine flache
  // Verlaufstabelle aller Einsatzplan-Zeilen (für die Übersicht unter der
  // aktuell angezeigten Woche) - beides neueste zuerst.
  const weeksWithData = useMemo(() => {
    const set = new Set(einsatz.map((e) => `${e.jahr}-${e.kw}`));
    return Array.from(set)
      .map((k) => {
        const [jahr, kw] = k.split("-").map(Number);
        return { jahr, kw };
      })
      .sort((a, b) => (b.jahr * 100 + b.kw) - (a.jahr * 100 + a.kw));
  }, [einsatz]);

  const einsatzHistory = useMemo(() => {
    return einsatz
      .slice()
      .sort((a, b) => (b.jahr * 100 + b.kw) - (a.jahr * 100 + a.kw))
      .map((e) => {
        const startKm = computeStartKm(e.jahr, e.kw, e.lkw);
        const endKm = e.endKm !== undefined && e.endKm !== "" ? Number(e.endKm) : null;
        return { ...e, startKmVal: startKm, endKmVal: endKm, wochenKm: startKm !== null && endKm !== null ? endKm - startKm : null };
      });
  }, [einsatz, fleet]);

  // "Wochen-Kontrolle": Touren der ausgewählten Woche, gruppiert nach LKW - als
  // reine Kontrollansicht (angelehnt an die LKW-Blöcke der alten Excel-
  // Wochenblätter KW01-KW52), damit man auf einen Blick sieht, was pro LKW
  // für die Woche schon erfasst wurde. Nutzt dieselbe Wochenauswahl
  // (epJahr/epKw) wie der Einsatzplan, damit man beim Wechseln der Tabs in
  // derselben Woche bleibt.
  const wochenBloecke = useMemo(() => {
    const weekTours = tours.filter(
      (t) => t.datum && isoWeekYear(t.datum) === epJahr && isoWeek(t.datum) === epKw
    );
    return fleetImZeitraum(wocheVon(epJahr, epKw), wocheBis(epJahr, epKw)).map((f) => {
      const rec = getEinsatz(epJahr, epKw, f.plate);
      const status = rec ? rec.status : "Aktiv";
      const fahrer = (rec && rec.fahrer) || f.driver || "";
      const touren = weekTours
        .filter((t) => t.lkw === f.plate)
        .sort((a, b) => (a.datum || "").localeCompare(b.datum || "") || (a.ankunft || "").localeCompare(b.ankunft || ""));
      const summe = touren.reduce((s, t) => s + gesamt(t), 0);
      // Start-/Ende-KM kommen aus dem Einsatzplan derselben Woche (wie in der
      // Wochen-KM-Berechnung dort) - Einsatztage/Ø pro Tag beziehen sich
      // bewusst auf die tatsächlich erfassten Touren dieser Woche (Kalendertage
      // mit mind. einer Tour), nicht auf die Wochen-KM.
      const startKm = computeStartKm(epJahr, epKw, f.plate);
      const endKm = rec && rec.endKm !== undefined && rec.endKm !== "" ? Number(rec.endKm) : null;
      const wochenKm = startKm !== null && endKm !== null ? endKm - startKm : null;
      const tage = new Set();
      touren.forEach((t) => { if (t.datum) tage.add(t.datum); });
      const einsatztage = tage.size;
      const proTag = einsatztage ? summe / einsatztage : 0;
      // Laufende Nummer je Tag mit Touren (in Datumsreihenfolge): damit lässt sich
      // die Schriftfarbe pro Fahrtag abwechseln, auch wenn dazwischen Tage ohne Tour liegen.
      const tagNr = {};
      touren.forEach((t) => { if (t.datum && !(t.datum in tagNr)) tagNr[t.datum] = Object.keys(tagNr).length; });
      return { plate: f.plate, fahrer, status, touren, summe, startKm, endKm, wochenKm, einsatztage, proTag, tagNr };
    });
  }, [tours, fleet, einsatz, epJahr, epKw]);

  // Export (PDF/Excel) nutzt exakt dieselbe Wochenauswahl und dieselben
  // vorberechneten LKW-Blöcke wie die Wochen-Kontrolle-Ansicht - was man dort
  // sieht, ist genau das, was exportiert wird.
  async function handleExportPdf() {
    setExportError("");
    setExportingPdf(true);
    try {
      const { exportWochenkontrollePdf } = await import("./export");
      const monday = isoWeekMonday(epJahr, epKw);
      const sunday = new Date(monday.getTime() + 6 * 86400000);
      exportWochenkontrollePdf({
        jahr: epJahr, kw: epKw,
        vonLabel: formatDateShort(monday), bisLabel: formatDateShort(sunday),
        bloecke: wochenBloecke,
      });
    } catch (e) {
      setExportError("PDF-Export fehlgeschlagen: " + e.message);
    } finally {
      setExportingPdf(false);
    }
  }

  async function handleExportExcel() {
    setExportError("");
    setExportingExcel(true);
    try {
      const { exportWochenkontrolleExcel } = await import("./export");
      const monday = isoWeekMonday(epJahr, epKw);
      const sunday = new Date(monday.getTime() + 6 * 86400000);
      await exportWochenkontrolleExcel({
        jahr: epJahr, kw: epKw,
        vonLabel: formatDateShort(monday), bisLabel: formatDateShort(sunday),
        bloecke: wochenBloecke,
      });
    } catch (e) {
      setExportError("Excel-Export fehlgeschlagen: " + e.message);
    } finally {
      setExportingExcel(false);
    }
  }

  const dashTours = useMemo(() => {
    // LKW/Fahrer-Filter gelten immer zuerst - unabhängig davon, ob die Tour ein
    // Datum hat. Vorher wurde bei fehlendem Datum sofort "true" zurückgegeben und
    // damit auch LKW-/Fahrer-Filter übersprungen (Touren tauchten fälschlich unter
    // jedem LKW/Fahrer im Dashboard auf).
    return tours.filter((t) => {
      if (dashFilters.lkw !== "ALLE" && t.lkw !== dashFilters.lkw) return false;
      if (dashFilters.fahrer !== "ALLE" && t.fahrer !== dashFilters.fahrer) return false;
      const hasDatumFilter = dashFilters.jahr !== "ALLE" || dashFilters.monat !== "ALLE" ||
        dashFilters.kw !== "ALLE" || dashFilters.von || dashFilters.bis;
      if (!t.datum) return !hasDatumFilter;
      if (dashFilters.jahr !== "ALLE" && t.datum.slice(0, 4) !== dashFilters.jahr) return false;
      if (dashFilters.monat !== "ALLE" && Number(t.datum.slice(5, 7)) !== Number(dashFilters.monat)) return false;
      if (dashFilters.kw !== "ALLE" && isoWeek(t.datum) !== Number(dashFilters.kw)) return false;
      if (dashFilters.von && t.datum < dashFilters.von) return false;
      if (dashFilters.bis && t.datum > dashFilters.bis) return false;
      return true;
    });
  }, [tours, dashFilters]);

  const kpi = useMemo(() => {
    const umsatz = dashTours.reduce((s, t) => s + gesamt(t), 0);
    const anzahl = dashTours.length;
    const offen = dashTours.filter((t) => t.status === "Offen").length;
    const reklamiert = dashTours.filter((t) => t.status === "Reklamiert").length;
    // Einsatztage = Tage, an denen ein LKW tatsächlich gefahren ist (mehrere Touren
    // am gleichen Tag mit demselben LKW zählen nur einmal). Gruppiert nach LKW+Datum,
    // damit z.B. zwei verschiedene LKWs am selben Kalendertag als 2 Einsatztage zählen.
    const tage = new Set();
    dashTours.forEach((t) => { if (t.lkw && t.datum) tage.add(`${t.lkw}|${t.datum}`); });
    const einsatztage = tage.size;
    return { umsatz, anzahl, offen, reklamiert, einsatztage, avg: einsatztage ? umsatz / einsatztage : 0 };
  }, [dashTours]);

  const perLkw = useMemo(() => {
    const map = {};
    dashTours.forEach((t) => {
      if (!t.lkw) return;
      if (!map[t.lkw]) map[t.lkw] = { umsatz: 0, touren: 0, tage: new Set() };
      map[t.lkw].umsatz += gesamt(t);
      map[t.lkw].touren += 1;
      if (t.datum) map[t.lkw].tage.add(t.datum);
    });
    return Object.entries(map)
      .map(([lkw, v]) => ({
        lkw, umsatz: v.umsatz, touren: v.touren, einsatztage: v.tage.size,
        proTag: v.tage.size ? v.umsatz / v.tage.size : 0,
      }))
      .sort((a, b) => b.umsatz - a.umsatz);
  }, [dashTours]);

  // Anteil einer Einsatzplan-Woche (Jahr/KW), der in den gewählten Dashboard-
  // Zeitraum fällt (0 = gar nicht, 1 = komplett). Die Tacho-KM liegen nur pro
  // Woche vor. Liegt die Woche nur teilweise im Zeitraum (z. B. Von/Bis mitten
  // in der Woche oder Monatswechsel), wird nicht die ganze Woche gezählt,
  // sondern der Anteil: bevorzugt nach den Tour-KM des LKW an den Tagen im
  // Zeitraum, sonst nach der Anzahl der Tage.
  function weekShareInDashRange(jahr, kw, lkw) {
    const monday = isoWeekMonday(jahr, kw);
    const hasFilter = dashFilters.jahr !== "ALLE" || dashFilters.monat !== "ALLE" ||
      dashFilters.kw !== "ALLE" || dashFilters.von || dashFilters.bis;
    const tage = [];
    for (let i = 0; i < 7; i++) {
      const d = toLocalISODate(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
      let ok = true;
      if (dashFilters.jahr !== "ALLE" && d.slice(0, 4) !== dashFilters.jahr) ok = false;
      else if (dashFilters.monat !== "ALLE" && Number(d.slice(5, 7)) !== Number(dashFilters.monat)) ok = false;
      else if (dashFilters.kw !== "ALLE" && isoWeek(d) !== Number(dashFilters.kw)) ok = false;
      else if (dashFilters.von && d < dashFilters.von) ok = false;
      else if (dashFilters.bis && d > dashFilters.bis) ok = false;
      tage.push({ d, ok });
    }
    const drin = tage.filter((x) => x.ok).length;
    if (!hasFilter || drin === 7) return 1;
    if (drin === 0) return 0;
    const wochenTage = new Set(tage.map((x) => x.d));
    const zeitraumTage = new Set(tage.filter((x) => x.ok).map((x) => x.d));
    let kmWoche = 0, kmDrin = 0;
    tours.forEach((t) => {
      if (t.lkw !== lkw || !t.datum || !wochenTage.has(t.datum)) return;
      const km = Number(t.km) || 0;
      kmWoche += km;
      if (zeitraumTage.has(t.datum)) kmDrin += km;
    });
    return kmWoche > 0 ? kmDrin / kmWoche : drin / 7;
  }

  // Gefahrene KM je LKW im gewählten Dashboard-Zeitraum (Woche/Monat/Jahr/
  // eigener Zeitraum - je nachdem, was oben gefiltert ist), statt wie zuvor
  // immer die Gesamt-KM seit dem Start-KM. Summiert die Wochen-Deltas
  // (Ende-KM minus Start-KM je Woche, aus computeStartKm) aller Wochen, die
  // in den Filter fallen - respektiert dabei auch LKW-/Fahrer-Filter.
  const periodKmPerLkw = useMemo(() => {
    const map = {};
    einsatz.forEach((e) => {
      if (dashFilters.lkw !== "ALLE" && e.lkw !== dashFilters.lkw) return;
      if (dashFilters.fahrer !== "ALLE" && e.fahrer !== dashFilters.fahrer) return;
      const anteil = weekShareInDashRange(e.jahr, e.kw, e.lkw);
      if (anteil <= 0) return;
      const startKm = computeStartKm(e.jahr, e.kw, e.lkw);
      const endKm = e.endKm !== undefined && e.endKm !== "" && e.endKm !== null ? Number(e.endKm) : null;
      if (startKm === null || endKm === null) return;
      map[e.lkw] = (map[e.lkw] || 0) + (endKm - startKm) * anteil;
    });
    return map;
  }, [einsatz, fleet, dashFilters, tours]);

  // Gesamt-KM im Dashboard-Zeitraum (Summe der Wochen-KM aller LKW laut
  // Einsatzplan) + Umsatz pro KM, wie in der Excel-Dashboard-Kopfzeile.
  const gefahreneKm = useMemo(
    () => Object.values(periodKmPerLkw).reduce((s, v) => s + (Number(v) || 0), 0),
    [periodKmPerLkw]
  );

  // Tourenstatus-Leiste (Offen / Reklamiert / Abgerechnet): Anzahl + Summe je
  // Status, respektiert alle Dashboard-Filter (anders als reklamationStats, das
  // immer alle Touren zählt).
  const dashStatusStats = useMemo(() => {
    const build = (status) => {
      const m = dashTours.filter((t) => t.status === status);
      return { anzahl: m.length, summe: m.reduce((s, t) => s + gesamt(t), 0) };
    };
    const teil = dashTours.filter((t) => t.status === "Teilabgerechnet");
    return {
      offen: build("Offen"), reklamiert: build("Reklamiert"), abgerechnet: build("Abgerechnet"),
      // Teilabgerechnet: Summe = noch offener Rest
      teil: { anzahl: teil.length, summe: teil.reduce((s, t) => s + offenBetrag(t), 0) },
    };
  }, [dashTours]);

  // Beschriftung der KM-Spalte im LKW-Ranking, passend zur gröbsten aktuell
  // gesetzten Zeitfilterung (Woche vor Monat vor Jahr vor eigenem Zeitraum),
  // damit auf einen Blick klar ist, worauf sich die angezeigte KM-Zahl bezieht.
  function kmColumnLabel() {
    if (dashFilters.kw !== "ALLE") return "KM (Woche)";
    if (dashFilters.monat !== "ALLE") return "KM (Monat)";
    if (dashFilters.jahr !== "ALLE") return "KM (Jahr)";
    if (dashFilters.von || dashFilters.bis) return "KM (Zeitraum)";
    return "KM (gesamt)";
  }

  const perFahrer = useMemo(() => {
    const map = {};
    dashTours.forEach((t) => {
      if (!t.fahrer) return;
      if (!map[t.fahrer]) map[t.fahrer] = { umsatz: 0, touren: 0, tage: new Set() };
      map[t.fahrer].umsatz += gesamt(t);
      map[t.fahrer].touren += 1;
      if (t.datum) map[t.fahrer].tage.add(t.datum);
    });
    return Object.entries(map)
      .map(([fahrer, v]) => ({
        fahrer, umsatz: v.umsatz, touren: v.touren, einsatztage: v.tage.size,
        proTag: v.tage.size ? v.umsatz / v.tage.size : 0,
      }))
      .sort((a, b) => b.umsatz - a.umsatz);
  }, [dashTours]);

  const perMonth = useMemo(() => {
    const map = {};
    dashTours.forEach((t) => {
      if (!t.datum) return;
      const m = Number(t.datum.slice(5, 7)) - 1;
      map[m] = (map[m] || 0) + gesamt(t);
    });
    return MONTHS.map((name, i) => ({ name, umsatz: map[i] || 0 }));
  }, [dashTours]);

  const topKunden = useMemo(() => {
    const map = {};
    dashTours.forEach((t) => {
      if (!t.kunde) return;
      map[t.kunde] = (map[t.kunde] || 0) + gesamt(t);
    });
    return Object.entries(map)
      .map(([kunde, umsatz]) => ({ kunde, umsatz }))
      .sort((a, b) => b.umsatz - a.umsatz)
      .slice(0, 8);
  }, [dashTours]);

  const suggestedFahrer = driverForWeek(form.lkw, form.datum);
  // Fracht und Diesel werden automatisch aus Staffelrate/Diesel-Index berechnet
  // (siehe calcFracht/calcDiesel) - nur bei Maut bleibt ein echter Vorschlag
  // nötig, und zwar cent-genau aus der letzten Tour desselben Kunden statt
  // eines Durchschnitts.
  const lastTour = lastTourFor(form.kunde);

  // Auswahlliste fürs Kunde-Feld: Kundenstamm (customers) PLUS alle Kunden, die
  // bereits in Touren vorkommen, aber (noch) nicht im Stamm stehen - so geht
  // kein Kunde verloren, auch wenn er nur einmal frei eingetippt wurde.
  const customerOptions = useMemo(() => {
    const known = new Set(ladestellen.map((l) => lsKey(l.kunde, l.ort)));
    const extra = new Map();
    tours.forEach((t) => {
      const name = (t.kunde || "").trim();
      if (!name) return;
      const key = lsKey(name, t.ort);
      if (known.has(key)) return;
      const prev = extra.get(key);
      if (!prev || (t.datum || "") > (prev.datum || "")) {
        extra.set(key, { name, plz: t.plz || "", ort: t.ort || "", datum: t.datum || "" });
      }
    });
    const fromLadestellen = ladestellen.map((l) => ({
      id: l.id, name: l.kunde, plz: l.plz, ort: l.ort, defaultMaut: l.maut,
    }));
    const fromTours = [...extra.entries()].map(([key, v]) => ({
      id: "tour:" + key, name: v.name, plz: v.plz, ort: v.ort, defaultMaut: "",
    }));
    return [...fromLadestellen, ...fromTours].sort((a, b) => a.name.localeCompare(b.name, "de") || (a.ort || "").localeCompare(b.ort || "", "de"));
  }, [ladestellen, tours]);

  // Neue Ladestellen automatisch anlegen: kommt in einer Tour (neu erfasst,
  // importiert, aus dem Frachtbrief ...) ein Kunde + Ort vor, den es noch nicht
  // gibt, wird die Ladestelle direkt gespeichert - mit der Maut dieser Tour
  // als erstem Vorschlag (bei "Anderer Auftraggeber" ohne Maut).
  useEffect(() => {
    if (!loaded || ladeSyncRef.current) return;
    const have = new Set(ladestellen.map((l) => lsKey(l.kunde, l.ort)));
    const missing = new Map();
    [...tours].sort((a, b) => (b.datum || "").localeCompare(a.datum || "")).forEach((t) => {
      if (!(t.kunde || "").trim() || !(t.ort || "").trim()) return;
      const k = lsKey(t.kunde, t.ort);
      if (have.has(k) || missing.has(k)) return;
      missing.set(k, { kunde: t.kunde, plz: t.plz, ort: t.ort, maut: t.andererAuftraggeber ? "" : t.maut });
    });
    if (missing.size === 0) return;
    ladeSyncRef.current = true;
    (async () => {
      try {
        for (const r of missing.values()) {
          // eslint-disable-next-line no-await-in-loop
          await db.ladestelleAnlegen(r);
        }
        setLadestellen(await db.fetchLadestellen());
      } catch (e) {
        console.error("Ladestellen konnten nicht angelegt werden", e);
      } finally {
        ladeSyncRef.current = false;
      }
    })();
  }, [loaded, tours, ladestellen]);

  // "Neue Tour": Kunde gewählt -> alle kundenspezifischen Felder aus dem
  // LETZTEN Auftrag dieses Kunden übernehmen. Bewusst NICHT übernommen (bleiben
  // wie im Formular): Auftrags-Nr., Container-Nr., Ankunft, Abfahrt, FD,
  // Wartezeit sowie Datum, LKW, Fahrer, Bemerkungen, Status und das Häkchen
  // "Anderer Auftraggeber" (nur der Nutzer setzt es). Der Diesel
  // wird mit dem Diesel-Index des Tourmonats neu berechnet (falls KM und Datum
  // vorhanden), sonst der Wert der letzten Tour übernommen.
  function fillFormFromCustomer(f, c) {
    const last = lastTourFor(c.name, c.plz, c.ort);
    if (!last) {
      return {
        last: null,
        form: {
          ...f, kunde: c.name, plz: c.plz || f.plz, ort: c.ort || f.ort,
          ...(!f.andererAuftraggeber && c.defaultMaut !== "" && c.defaultMaut !== null ? { maut: c.defaultMaut } : {}),
        },
      };
    }
    const v = (x) => (x === undefined || x === null ? "" : x);
    let next = {
      ...f, kunde: c.name,
      plz: last.plz || c.plz || f.plz, ort: last.ort || c.ort || f.ort,
      fracht: v(last.fracht),
    };
    // Das Häkchen "Anderer Auftraggeber" setzt/entfernt NUR der Nutzer selbst
    // (wird nie aus dem letzten Auftrag übernommen). Ist es gesetzt, bleiben die
    // gesperrten Felder leer; sonst kommen KM/ADR/Multistop/Maut/Diesel aus
    // dem letzten Auftrag.
    if (f.andererAuftraggeber) {
      const fracht = next.fracht;
      next = { ...clearLockedFields(next), fracht };
    } else {
      next = {
        ...next, km: v(last.km), adr: v(last.adr), multistop: v(last.multistop),
        maut: c.defaultMaut !== "" && c.defaultMaut !== null && c.defaultMaut !== undefined ? c.defaultMaut : v(last.maut),
        diesel: v(last.diesel),
      };
      const d = calcDiesel(next.km, next.datum);
      if (d !== "") next.diesel = d;
    }
    return { form: next, last };
  }

  // Formular "Neue Tour" als Element, damit es sowohl im Tab "Neue Tour" als
  // auch im Frachtbrief-Eingang (neben der Frachtbrief-Vorschau) erscheint.
  const neueTourCard = (
      <div className="neue-tour-card" style={{ maxWidth: 640, flex: "1 1 480px", background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 24 }}>
        <div style={{ marginBottom: 18, padding: 14, background: fbInfo ? WARN_BG : BG, border: `1px dashed ${BORDER}`, borderRadius: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button type="button" className="primary" disabled={tourStarted} onClick={() => setTourStarted(true)}
              style={tourStarted ? { opacity: 0.55, cursor: "default" } : undefined}>
              <Play size={14} /> {tourStarted ? "Erfassung läuft" : "Tour erfassen starten"}
            </button>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: fbLoading ? "default" : "pointer", padding: "7px 12px", border: `1px solid ${BORDER}`, borderRadius: 8, background: CARD, fontSize: 13, fontWeight: 500, opacity: fbLoading ? 0.6 : 1 }}>
              {fbLoading ? <Loader2 size={14} /> : <FileScan size={14} />}
              {fbLoading ? "Wird ausgelesen …" : "Frachtbrief hochladen"}
              <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"
                style={{ display: "none" }} onChange={handleFrachtbriefUpload} disabled={fbLoading} />
            </label>
            <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>{tourStarted ? "PDF oder Foto - füllt das Formular automatisch aus" : "Erst \"Tour erfassen starten\" klicken - oder direkt einen Frachtbrief hochladen"}</span>
            {fbInfo && (
              <button type="button" className="ghost" style={{ padding: "4px 8px", fontSize: 12 }} onClick={() => setFbInfo(null)}>
                <X size={12} /> Hinweis ausblenden
              </button>
            )}
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, marginBottom: 0, fontSize: 13, color: tourStarted ? TEXT : TEXT_MUTED, cursor: tourStarted ? "pointer" : "default" }}>
            <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={!!form.andererAuftraggeber} disabled={!tourStarted}
              onChange={(e) => {
                setForm(toggleAnderer(form, e.target.checked));
                if (e.target.checked) setFormErrors(formErrors.filter((k) => !ANDERER_NICHT_PFLICHT.includes(k)));
              }} />
            <span style={{ fontWeight: 500 }}>Anderer Auftraggeber</span>
            <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>· nur Fracht erfassen (Container, Zeiten, KM und übrige Kosten gesperrt)</span>
          </label>
          {eingangRow && (
            <div style={{ marginTop: 10, fontSize: 12.5, color: MARINE, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Inbox size={14} /> {eingangRow.quelle === "buero"
                    ? <>Im Büro hochgeladen{eingangRow.dateiname ? <> (<strong>{eingangRow.dateiname}</strong>)</> : null} - wird beim Speichern mit der Tour verknüpft</>
                    : <>Aus der Fahrer-App: gesendet von <strong>{eingangRow.fahrer}</strong> am {new Date(eingangRow.created_at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</>}
              <button type="button" className="ghost" style={{ padding: "3px 8px", fontSize: 12 }} onClick={openEingangPdf}>Original ansehen</button>
            </div>
          )}
          {fbError && <div style={{ marginTop: 10, fontSize: 12.5, color: DANGER }}>{fbError}</div>}
          {fbInfo && (
            <div style={{ marginTop: 10, fontSize: 12.5, color: AMBER_DARK }}>
              <div>Daten aus Frachtbrief übernommen - bitte alle amber markierten Felder prüfen, bevor du speicherst.</div>
              {fbInfo.unsure.size > 0 && (
                <div style={{ marginTop: 4 }}>KI unsicher bei: {[...fbInfo.unsure].join(", ")}</div>
              )}
              {fbInfo.lkwWarn && <div style={{ marginTop: 4 }}>{fbInfo.lkwWarn}</div>}
              {fbInfo.locationNote && <div style={{ marginTop: 4 }}>{fbInfo.locationNote}</div>}
              {fbInfo.timeWarn && <div style={{ marginTop: 4 }}>{fbInfo.timeWarn}</div>}
            </div>
          )}
        </div>
        <fieldset disabled={!tourStarted} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, opacity: tourStarted ? 1 : 0.5 }}>
        <div className="neue-tour-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
          <div>
            <label>Datum *</label>
            <input type="date" value={form.datum} style={fbFieldStyle("datum", fbInfo, formErrors)}
              onChange={(e) => { handleDatumChange(e.target.value, setForm, form); setFormErrors(formErrors.filter((k) => k !== "datum")); clearFbFlag("datum"); }} />
          </div>
          <div>
            <label>LKW *</label>
            <select value={form.lkw} style={fbFieldStyle("lkw", fbInfo, formErrors)}
              onChange={(e) => { handlePlateChange(e.target.value, setForm, form); setFormErrors(formErrors.filter((k) => k !== "lkw")); clearFbFlag("lkw"); }}>
              <option value="">Auswählen …</option>
              {fleetImZeitraum(form.datum, form.datum, form.lkw).map((f) => <option key={f.plate} value={f.plate}>{f.plate}</option>)}
            </select>
          </div>
          <div>
            <label>Fahrer * {suggestedFahrer && <span style={{ color: TEXT_MUTED }}>· aus Einsatzplan übernommen</span>}</label>
            <select value={form.fahrer} style={fbFieldStyle("fahrer", fbInfo, formErrors)}
              onChange={(e) => { setForm({ ...form, fahrer: e.target.value }); setFormErrors(formErrors.filter((k) => k !== "fahrer")); clearFbFlag("fahrer"); }}>
              <option value="">Bitte wählen …</option>
              {fahrerOptionenFuer(form.datum, form.datum, form.fahrer).map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </div>
          <div>
            <label>Auftrags-Nr. *</label>
            <input value={form.auftragsNr} style={fbFieldStyle("auftragsNr", fbInfo, formErrors)}
              onChange={(e) => { setForm({ ...form, auftragsNr: e.target.value }); setFormErrors(formErrors.filter((k) => k !== "auftragsNr")); clearFbFlag("auftragsNr"); }} />
          </div>
          <div>
            <label>Container-Nr.{!form.andererAuftraggeber && " *"}</label>
            <input value={form.containerNr} disabled={form.andererAuftraggeber} style={{ ...fbFieldStyle("containerNr", fbInfo, formErrors), ...lockStyle(form.andererAuftraggeber) }}
              onChange={(e) => { setForm({ ...form, containerNr: e.target.value.toUpperCase() }); setFormErrors(formErrors.filter((k) => k !== "containerNr")); clearFbFlag("containerNr"); }}
              onBlur={() => setForm({ ...form, containerNr: normalizeContainerNr(form.containerNr) })} />
          </div>
          <div>
            <label>Kunde / Ladestelle *</label>
            <CustomerAutocomplete
              customers={customerOptions}
              value={form.kunde}
              style={fbFieldStyle("kunde", fbInfo, formErrors)}
              onChange={(v) => { setForm({ ...form, kunde: v }); setFormErrors(formErrors.filter((k) => k !== "kunde")); clearFbFlag("kunde"); }}
              onSelect={(c) => {
                const { form: filled, last } = fillFormFromCustomer(form, c);
                setForm(filled);
                setKundeFillNote(last
                  ? { kunde: c.name, text: `Vorbelegt aus dem letzten Auftrag vom ${formatDateDMY(last.datum)}${last.auftragsNr ? ` (${last.auftragsNr})` : ""} - Auftrags-Nr., Container, Zeiten, FD und Wartezeit bitte selbst eintragen.` }
                  : null);
                setFormErrors(formErrors.filter((k) => !["kunde", "plz", "ort", "km", "fracht"].includes(k)));
                clearFbFlag("kunde"); clearFbFlag("plz"); clearFbFlag("ort");
              }}
            />
            {kundeFillNote && kundeFillNote.kunde === form.kunde && (
              <div style={{ marginTop: 4, fontSize: 11.5, color: TEXT_MUTED }}>{kundeFillNote.text}</div>
            )}
          </div>
          <div>
            <label>PLZ * {lastTour && <span style={{ color: TEXT_MUTED }}>· Vorschlag: {lastTour.plz}</span>}</label>
            <input value={form.plz} style={fbFieldStyle("plz", fbInfo, formErrors)}
              onChange={(e) => { setForm({ ...form, plz: e.target.value }); setFormErrors(formErrors.filter((k) => k !== "plz")); clearFbFlag("plz"); }} />
          </div>
          <div>
            <label>Ort * {lastTour && <span style={{ color: TEXT_MUTED }}>· Vorschlag: {lastTour.ort}</span>}</label>
            <input value={form.ort} style={fbFieldStyle("ort", fbInfo, formErrors)}
              onChange={(e) => { setForm({ ...form, ort: e.target.value }); setFormErrors(formErrors.filter((k) => k !== "ort")); clearFbFlag("ort"); }} />
          </div>
          <div>
            <label>Ankunft{!form.andererAuftraggeber && " *"}</label>
            <input type="time" value={form.ankunft} disabled={form.andererAuftraggeber} style={{ ...fbFieldStyle("ankunft", fbInfo, formErrors), ...lockStyle(form.andererAuftraggeber) }}
              onChange={(e) => { setForm({ ...form, ankunft: e.target.value }); setFormErrors(formErrors.filter((k) => k !== "ankunft")); clearFbFlag("ankunft"); }} />
          </div>
          <div>
            <label>Abfahrt{!form.andererAuftraggeber && " *"}</label>
            <input type="time" value={form.abfahrt} disabled={form.andererAuftraggeber} style={{ ...fbFieldStyle("abfahrt", fbInfo, formErrors), ...lockStyle(form.andererAuftraggeber) }}
              onChange={(e) => { setForm({ ...form, abfahrt: e.target.value }); setFormErrors(formErrors.filter((k) => k !== "abfahrt")); clearFbFlag("abfahrt"); }} />
          </div>
          <div>
            <label>Abrechnungs-KM{!form.andererAuftraggeber && " *"}</label>
            <input type="number" value={form.km} disabled={form.andererAuftraggeber} style={{ ...fbFieldStyle("km", fbInfo, formErrors), ...lockStyle(form.andererAuftraggeber) }}
              onChange={(e) => {
                const km = e.target.value;
                const fracht = calcFracht(km);
                const diesel = calcDiesel(km, form.datum);
                setForm({ ...form, km, ...(fracht !== "" ? { fracht } : {}), ...(diesel !== "" ? { diesel } : {}) });
                setFormErrors(formErrors.filter((k) => k !== "km"));
                clearFbFlag("km");
              }} />
          </div>

          {[
            ["fracht", "Fracht (€)", "automatisch aus Staffelrate"],
            ["fd", "FD (€)", null],
            ["adr", "ADR (€)", null],
            ["multistop", "Multistop (€)", null],
            ["wartezeit", "Wartezeit (€)", null],
            ["maut", "Maut (€)", null],
            ["diesel", "Diesel (€)", "automatisch aus Diesel-Index"],
          ].map(([key, lbl, hint]) => {
            const locked = form.andererAuftraggeber && ANDERER_GESPERRT.includes(key);
            return (
            <div key={key}>
              <label>
                {lbl}
                {hint && !form.andererAuftraggeber && <span style={{ color: TEXT_MUTED }}> · {hint}</span>}
                {key === "maut" && mautVorschlag(form.kunde, form.plz, form.ort) !== "" && (
                  <span style={{ color: TEXT_MUTED }}> · Vorschlag: {euro(mautVorschlag(form.kunde, form.plz, form.ort))}</span>
                )}
              </label>
              <input type="number" value={form[key]} disabled={locked} style={lockStyle(locked)} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            </div>
            );
          })}

          <div style={{ gridColumn: "1 / -1" }}>
            <label>Bemerkungen</label>
            <textarea rows={2} value={form.bemerkungen} onChange={(e) => setForm({ ...form, bemerkungen: e.target.value })} />
          </div>

          <div style={{ gridColumn: "1 / -1" }}>
            <label>Status *</label>
            <select value={form.status} style={statusFieldStyle(form.status, formErrors)}
              onChange={(e) => { setForm({ ...form, status: e.target.value }); setFormErrors(formErrors.filter((k) => k !== "status")); }}>
              <option value="">Bitte wählen …</option>
              <option>Offen</option><option>Reklamiert</option><option>Abgerechnet</option>
            </select>
          </div>
        </div>
        </fieldset>

        <div style={{ marginTop: 18, background: BG, borderRadius: 8, padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 13, fontWeight: 500, color: TEXT_MUTED }}>Gesamtsumme</span>
          <span className="mono" style={{ fontSize: 18, fontWeight: 600, color: MARINE }}>{euro(gesamt(form))}</span>
        </div>

        <div style={{ marginTop: 18, display: "flex", alignItems: "center", gap: 14 }}>
          <button className="primary" disabled={!tourStarted} style={!tourStarted ? { opacity: 0.5, cursor: "default" } : undefined} onClick={handleSave}><Save size={15} /> Tour speichern</button>
          <button type="button" className="ghost" onClick={handleCancelNewTour}><X size={15} /> Abbrechen</button>
          {saveNote && <span style={{ fontSize: 12.5, color: formErrors.length > 0 ? DANGER : SUCCESS }}>{saveNote}</span>}
        </div>
        <div style={{ fontSize: 11, color: TEXT_MUTED, marginTop: 10 }}>* Pflichtfeld</div>
      </div>
  );

  const tabs = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "neu", label: "Neue Tour", icon: PlusCircle },
    { id: "eingang", label: eingangNeu > 0 ? `Frachtbrief-Eingang (${eingangNeu})` : "Frachtbrief-Eingang", icon: Inbox },
    { id: "wochenkontrolle", label: "Wochen-Kontrolle", icon: ListChecks },
    { id: "touren", label: "Touren", icon: Truck },
    { id: "ladestellen", label: "Ladestellen", icon: MapPin },
    { id: "suche", label: "Suche", icon: SearchIcon },
    { id: "reklamationen", label: "Reklamationen", icon: AlertTriangle },
    { id: "gutschriften", label: "Gutschriften", icon: Receipt },
    { id: "fuhrpark", label: "Fuhrpark", icon: Gauge },
    { id: "einsatz", label: "Einsatzplan", icon: CalendarClock },
    { id: "stamm", label: "Stammdaten", icon: Users },
    { id: "import", label: "Import", icon: Upload },
    { id: "export", label: "Export", icon: FileDown },
  ];

  if (!loaded) {
    return (
      <div style={{ padding: 40, textAlign: "center", color: TEXT_MUTED, fontFamily: "'Space Grotesk', sans-serif" }}>
        Lade Daten …
      </div>
    );
  }

  return (
    <div className="app-shell" style={{ fontFamily: "'Space Grotesk', sans-serif", background: BG, minHeight: "100vh", color: TEXT, display: "flex" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap');
        .mono { font-family: 'IBM Plex Mono', monospace; }
        input, select, textarea {
          font-family: 'Space Grotesk', sans-serif;
          font-size: 13px;
          border: 1px solid ${BORDER};
          border-radius: 6px;
          padding: 7px 10px;
          background: #fff;
          color: ${TEXT};
          width: 100%;
          box-sizing: border-box;
        }
        input:focus, select:focus, textarea:focus {
          outline: none;
          border-color: ${AMBER};
        }
        label { font-size: 11px; color: ${TEXT_MUTED}; display: block; margin-bottom: 4px; font-weight: 500; }
        table { border-collapse: collapse; width: 100%; }
        th { text-align: left; font-size: 11px; color: ${TEXT_MUTED}; font-weight: 500; padding: 8px 10px; border-bottom: 1px solid ${BORDER}; }
        td { padding: 8px 10px; font-size: 13px; border-bottom: 1px solid ${BORDER}; }
        tr:hover td { background: #FAFBFC; }
        button.primary {
          background: ${AMBER}; color: ${AMBER_DARK}; border: none; border-radius: 6px;
          padding: 9px 18px; font-weight: 600; font-size: 13px; cursor: pointer;
          display: inline-flex; align-items: center; gap: 6px;
        }
        button.primary:hover { filter: brightness(0.96); }
        button.ghost {
          background: transparent; border: 1px solid ${BORDER}; color: ${TEXT};
          border-radius: 6px; padding: 7px 12px; font-size: 13px; cursor: pointer;
          display: inline-flex; align-items: center; gap: 6px;
        }
        button.ghost:hover { border-color: ${MARINE}; }

        /* --- Mobile (Smartphone): Seitenleiste wird zum ausklappbaren Menü,
           Formular-Grid wird einspaltig, Inhalte bekommen weniger Padding. --- */
        .mobile-topbar { display: none; }
        .mobile-backdrop { display: none; }
        @media (max-width: 820px) {
          .app-shell { display: block !important; }
          .sidebar {
            position: fixed !important; top: 0; left: 0; z-index: 50;
            transform: translateX(-100%);
            transition: transform 0.2s ease;
            box-shadow: 4px 0 18px rgba(0,0,0,0.25);
          }
          .sidebar.open { transform: translateX(0); }
          .main-content { width: 100%; }
          .content-padding { padding: 16px !important; }
          .mobile-topbar {
            display: flex !important; align-items: center; gap: 12px;
            padding: 12px 16px; background: ${MARINE}; position: sticky; top: 0; z-index: 20;
          }
          .mobile-backdrop {
            display: block; position: fixed; inset: 0; background: rgba(0,0,0,0.4); z-index: 40;
          }
          .neue-tour-grid { grid-template-columns: 1fr !important; }
          .dash-kpi-grid { grid-template-columns: repeat(2, 1fr) !important; }
          .dash-status-grid { grid-template-columns: 1fr !important; }
          .neue-tour-card { max-width: 100% !important; flex-basis: 100% !important; }
        }
      `}</style>

      {mobileNavOpen && (
        <div className="mobile-backdrop" onClick={() => setMobileNavOpen(false)} />
      )}

      {/* Hauptnavigation als linke Seitenleiste (statt oben) - auf Nutzerwunsch,
          moderneres Layout. Bleibt beim Scrollen des Inhalts stehen (sticky).
          Auf schmalen Bildschirmen (Smartphone) wird sie stattdessen per
          Hamburger-Button ein-/ausgeblendet (siehe .sidebar-Regeln oben). */}
      <div className={"sidebar" + (mobileNavOpen ? " open" : "")} style={{
        width: 226, flexShrink: 0, background: MARINE, display: "flex", flexDirection: "column",
        padding: "22px 0", position: "sticky", top: 0, alignSelf: "flex-start", height: "100vh", overflowY: "auto",
      }}>
        <div style={{ padding: "0 22px", marginBottom: 28 }}>
          <div style={{ color: "#fff", fontSize: 18, fontWeight: 600, letterSpacing: 0.2 }}>Tourenliste</div>
          <div style={{ color: "#9FB3C4", fontSize: 11.5, marginTop: 3, lineHeight: 1.4 }}>Fuhrpark &amp; Touren, geteilt für alle</div>
          <div style={{ height: 3, width: 40, background: AMBER, borderRadius: 2, marginTop: 12 }} />
        </div>
        <nav style={{ display: "flex", flexDirection: "column", gap: 1 }}>
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => { setTab(t.id); setMobileNavOpen(false); }}
                style={{
                  background: active ? "rgba(255,255,255,0.09)" : "none",
                  border: "none", cursor: "pointer", width: "100%", textAlign: "left",
                  borderLeft: active ? `3px solid ${AMBER}` : "3px solid transparent",
                  padding: "11px 19px", fontSize: 13, fontWeight: 500,
                  display: "flex", alignItems: "center", gap: 10,
                  color: active ? "#fff" : "#9FB3C4",
                }}
              >
                <Icon size={16} /> {t.label}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="main-content" style={{ flex: 1, minWidth: 0 }}>
        <div className="mobile-topbar">
          <button
            onClick={() => setMobileNavOpen(true)}
            aria-label="Menü öffnen"
            style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", display: "flex", padding: 4 }}
          >
            <Menu size={22} />
          </button>
          <span style={{ color: "#fff", fontSize: 15, fontWeight: 600 }}>Tourenliste</span>
        </div>
        {storageError && (
          <div style={{
            background: DANGER_BG, color: DANGER, fontSize: 12.5, fontWeight: 500,
            padding: "10px 28px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
          }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <AlertTriangle size={14} /> {storageError}
            </span>
            <button className="ghost" style={{ padding: "3px 8px", borderColor: DANGER, color: DANGER }} onClick={() => setStorageError("")}>
              <X size={12} />
            </button>
          </div>
        )}

        <div className="content-padding" style={{ padding: 28 }}>
        {tab === "dashboard" && (
          <div>
            <PageHeading icon={LayoutDashboard} title="Dashboard" subtitle="Umsatz, Touren und Kennzahlen im Überblick" />
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: "14px 18px", marginBottom: 20 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 10 }}>
                <div>
                  <label>Jahr</label>
                  <select value={dashFilters.jahr} onChange={(e) => setDashFilters({ ...dashFilters, jahr: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {years.map((y) => <option key={y} value={y}>{y}</option>)}
                  </select>
                </div>
                <div>
                  <label>LKW</label>
                  <select value={dashFilters.lkw} onChange={(e) => setDashFilters({ ...dashFilters, lkw: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {fleet.map((f) => <option key={f.plate} value={f.plate}>{f.plate}</option>)}
                  </select>
                </div>
                <div>
                  <label>Fahrer</label>
                  <select value={dashFilters.fahrer} onChange={(e) => setDashFilters({ ...dashFilters, fahrer: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {allDrivers.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <label>Monat</label>
                  <select value={dashFilters.monat} onChange={(e) => setDashFilters({ ...dashFilters, monat: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </div>
                <div>
                  <label>KW</label>
                  <select value={dashFilters.kw} onChange={(e) => setDashFilters({ ...dashFilters, kw: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {Array.from({ length: 53 }, (_, i) => i + 1).map((w) => <option key={w} value={w}>{w}</option>)}
                  </select>
                </div>
                <div>
                  <label>Datum von</label>
                  <input type="date" value={dashFilters.von} onChange={(e) => setDashFilters({ ...dashFilters, von: e.target.value })} />
                </div>
                <div>
                  <label>Datum bis</label>
                  <input type="date" value={dashFilters.bis} onChange={(e) => setDashFilters({ ...dashFilters, bis: e.target.value })} />
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                {(() => {
                  // Schnellauswahl: immer vom heutigen Tag bzw. der aktuellen Woche (Mo-So) aus
                  // gerechnet. Setzt Von/Bis und leert Jahr/Monat/KW; LKW/Fahrer bleiben erhalten.
                  const heute = new Date();
                  const heuteIso = toLocalISODate(heute);
                  const wDay = (heute.getDay() + 6) % 7;
                  const mo = toLocalISODate(new Date(heute.getFullYear(), heute.getMonth(), heute.getDate() - wDay));
                  const so = toLocalISODate(new Date(heute.getFullYear(), heute.getMonth(), heute.getDate() - wDay + 6));
                  const schnell = [
                    { label: "Heute", von: heuteIso, bis: heuteIso },
                    { label: "Diese Woche", von: mo, bis: so },
                  ];
                  return schnell.map((q) => {
                    const aktiv = dashFilters.von === q.von && dashFilters.bis === q.bis &&
                      dashFilters.jahr === "ALLE" && dashFilters.monat === "ALLE" && dashFilters.kw === "ALLE";
                    return (
                      <button key={q.label} className="ghost"
                        style={aktiv ? { background: MARINE, color: "#fff", borderColor: MARINE } : undefined}
                        onClick={() => setDashFilters({ ...dashFilters, jahr: "ALLE", monat: "ALLE", kw: "ALLE", von: q.von, bis: q.bis })}>
                        {q.label}
                      </button>
                    );
                  });
                })()}
                <button className="ghost"
                  onClick={() => setDashFilters({ jahr: "ALLE", lkw: "ALLE", fahrer: "ALLE", monat: "ALLE", kw: "ALLE", von: "", bis: "" })}>
                  Filter zurücksetzen
                </button>
              </div>
            </div>

            <div className="dash-kpi-grid" style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 14, marginBottom: 16 }}>
              {[
                { label: "Umsatz", val: euro(kpi.umsatz) },
                { label: "Umsatz / km", val: gefahreneKm > 0 ? `${euro(kpi.umsatz / gefahreneKm)}/km` : "–" },
                { label: "Gefahrene km", val: `${Math.round(gefahreneKm).toLocaleString("de-DE")} km` },
                { label: "Touren", val: kpi.anzahl.toLocaleString("de-DE") },
                { label: "Ø Umsatz / Einsatztag", val: euro(kpi.avg), sub: `${kpi.einsatztage.toLocaleString("de-DE")} Einsatztage` },
              ].map((k) => (
                <div key={k.label} style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
                  <div style={{ background: MARINE, color: AMBER, fontSize: 11, fontWeight: 600, padding: "8px 14px" }}>
                    {k.label.toUpperCase()}
                  </div>
                  <div className="mono" style={{ fontSize: 22, fontWeight: 600, padding: k.sub ? "14px 14px 4px" : "14px 14px", color: MARINE }}>
                    {k.val}
                  </div>
                  {k.sub && (
                    <div style={{ fontSize: 11, color: TEXT_MUTED, padding: "0 14px 10px" }}>{k.sub}</div>
                  )}
                </div>
              ))}
            </div>

            {/* Tourenstatus wie im Excel-Dashboard: Anzahl + Summe je Status
                (Farben = Status-Farben aus den KW-Blättern). */}
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden", marginBottom: 24 }}>
              <div style={{ background: MARINE, color: AMBER, fontSize: 11, fontWeight: 600, padding: "8px 14px" }}>
                TOURENSTATUS
              </div>
              <div className="dash-status-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}>
                {[
                  { label: "Offen", stat: dashStatusStats.offen, bg: "#FFFF99", text: "#6B5900" },
                  { label: "Reklamiert", stat: dashStatusStats.reklamiert, bg: "#FF9966", text: "#7A2E00" },
                  { label: "Teilabgerechnet (offen)", stat: dashStatusStats.teil, bg: "#B3D9FF", text: "#0B3D6B" },
                  { label: "Abgerechnet", stat: dashStatusStats.abgerechnet, bg: "#99FF99", text: "#1B5E20" },
                ].map((s) => (
                  <div key={s.label}>
                    <div style={{ background: s.bg, color: s.text, fontSize: 12, fontWeight: 700, textAlign: "center", padding: "6px 10px" }}>
                      {s.label.toUpperCase()}
                    </div>
                    <div className="mono" style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", padding: "12px 16px", fontSize: 15, fontWeight: 600, color: MARINE }}>
                      <span>{s.stat.anzahl.toLocaleString("de-DE")} Touren</span>
                      <span>{euro(s.stat.summe)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 16, marginBottom: 16 }}>
              <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18 }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Umsatz je LKW</div>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={perLkw}>
                    <CartesianGrid strokeDasharray="3 3" stroke={BORDER} vertical={false} />
                    <XAxis dataKey="lkw" tick={{ fontSize: 11, fill: TEXT_MUTED }} />
                    <YAxis tick={{ fontSize: 11, fill: TEXT_MUTED }} width={50} />
                    <Tooltip formatter={(v) => euro(v)} contentStyle={{ fontSize: 12, borderRadius: 6 }} />
                    <Bar dataKey="umsatz" radius={[4, 4, 0, 0]}>
                      {perLkw.map((_, i) => <Cell key={i} fill={i === 0 ? AMBER : MARINE_LIGHT} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18 }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Top Kunden</div>
                {topKunden.length === 0 && <div style={{ fontSize: 12, color: TEXT_MUTED }}>Noch keine Touren erfasst.</div>}
                {topKunden.map((k, i) => (
                  <div key={k.kunde} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: i < topKunden.length - 1 ? `1px solid ${BORDER}` : "none" }}>
                    <span style={{ fontSize: 12.5 }}>{k.kunde}</span>
                    <span className="mono" style={{ fontSize: 12.5, fontWeight: 500 }}>{euro(k.umsatz)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18, marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>LKW-Ranking</div>
              {perLkw.length === 0 && <div style={{ fontSize: 12, color: TEXT_MUTED }}>Noch keine Touren mit LKW erfasst.</div>}
              {perLkw.length > 0 && (
                <table>
                  <thead>
                    <tr>
                      <th>LKW</th><th style={{ textAlign: "right" }}>Umsatz</th><th style={{ textAlign: "right" }}>Touren</th>
                      <th style={{ textAlign: "right" }}>Einsatztage</th><th style={{ textAlign: "right" }}>Ø Umsatz/Tag</th>
                      <th style={{ textAlign: "right" }}>{kmColumnLabel()}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {perLkw.map((l) => {
                      const km = periodKmPerLkw[l.lkw];
                      return (
                        <tr key={l.lkw}>
                          <td>{l.lkw}</td>
                          <td className="mono" style={{ textAlign: "right" }}>{euro(l.umsatz)}</td>
                          <td className="mono" style={{ textAlign: "right" }}>{l.touren}</td>
                          <td className="mono" style={{ textAlign: "right" }}>{l.einsatztage}</td>
                          <td className="mono" style={{ textAlign: "right" }}>{euro(l.proTag)}</td>
                          <td className="mono" style={{ textAlign: "right" }}>
                            {km === null || km === undefined ? "–" : `${km.toLocaleString("de-DE")} km`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18, marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Fahrer-Ranking</div>
              {perFahrer.length === 0 && <div style={{ fontSize: 12, color: TEXT_MUTED }}>Noch keine Touren mit Fahrer erfasst.</div>}
              {perFahrer.length > 0 && (
                <table>
                  <thead>
                    <tr><th>Fahrer</th><th style={{ textAlign: "right" }}>Umsatz</th><th style={{ textAlign: "right" }}>Touren</th><th style={{ textAlign: "right" }}>Einsatztage</th><th style={{ textAlign: "right" }}>Ø Umsatz/Tag</th></tr>
                  </thead>
                  <tbody>
                    {perFahrer.map((f) => (
                      <tr key={f.fahrer}>
                        <td>{f.fahrer}</td>
                        <td className="mono" style={{ textAlign: "right" }}>{euro(f.umsatz)}</td>
                        <td className="mono" style={{ textAlign: "right" }}>{f.touren}</td>
                        <td className="mono" style={{ textAlign: "right" }}>{f.einsatztage}</td>
                        <td className="mono" style={{ textAlign: "right" }}>{euro(f.proTag)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Monatstrend</div>
              <ResponsiveContainer width="100%" height={200}>
                <LineChart data={perMonth}>
                  <CartesianGrid strokeDasharray="3 3" stroke={BORDER} vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: TEXT_MUTED }} />
                  <YAxis tick={{ fontSize: 11, fill: TEXT_MUTED }} width={50} />
                  <Tooltip formatter={(v) => euro(v)} contentStyle={{ fontSize: 12, borderRadius: 6 }} />
                  <Line type="monotone" dataKey="umsatz" stroke={AMBER} strokeWidth={2.5} dot={{ r: 3, fill: AMBER }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {tab === "touren" && (
          <div>
            <PageHeading icon={Truck} title="Touren" subtitle="Alle erfassten Touren" />
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: "14px 18px", marginBottom: 14 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
                <div>
                  <label>Datum von</label>
                  <input type="date" value={tourenFilter.von} onChange={(e) => setTourenFilter({ ...tourenFilter, von: e.target.value })} />
                </div>
                <div>
                  <label>Datum bis</label>
                  <input type="date" value={tourenFilter.bis} onChange={(e) => setTourenFilter({ ...tourenFilter, bis: e.target.value })} />
                </div>
                <div>
                  <label>Monat</label>
                  <select value={tourenMonat} onChange={(e) => setTourenMonat(e.target.value)}>
                    <option value="ALLE">Alle</option>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </div>
                <div>
                  <label>KW</label>
                  <select value={tourenFilter.kw} onChange={(e) => setTourenFilter({ ...tourenFilter, kw: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {tourenKwOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
                <div>
                  <label>Kunde</label>
                  <input type="text" placeholder="Name enthält…" value={tourenFilter.kunde}
                    onChange={(e) => setTourenFilter({ ...tourenFilter, kunde: e.target.value })} />
                </div>
                <div>
                  <label>Kennzeichen</label>
                  <select value={tourenFilter.lkw} onChange={(e) => setTourenFilter({ ...tourenFilter, lkw: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {fleet.map((f) => <option key={f.plate} value={f.plate}>{f.plate}</option>)}
                  </select>
                </div>
                <div>
                  <label>Status</label>
                  <select value={tourenFilter.status} onChange={(e) => setTourenFilter({ ...tourenFilter, status: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    <option value="Offen">Offen</option>
                    <option value="Reklamiert">Reklamiert</option>
                    <option value="Teilabgerechnet">Teilabgerechnet</option>
                    <option value="Abgerechnet">Abgerechnet</option>
                  </select>
                </div>
                <div>
                  <label>Fahrer</label>
                  <select value={tourenFilter.fahrer} onChange={(e) => setTourenFilter({ ...tourenFilter, fahrer: e.target.value })}>
                    <option value="ALLE">Alle</option>
                    {allDrivers.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 10, flexWrap: "wrap" }}>
                <button className="ghost" disabled={!tourenFilterAktiv}
                  onClick={() => { setTourenMonat("ALLE"); setTourenFilter(TOUREN_FILTER_LEER); }}>
                  Filter zurücksetzen
                </button>
                <span style={{ fontSize: 12.5, color: TEXT_MUTED }}>
                  {tourenList.length} von {tours.length} Touren · Summe <span className="mono" style={{ fontWeight: 600 }}>{euro(tourenSumme)}</span>
                </span>
              </div>
            </div>
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
              <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Datum</th><th>KW</th><th>LKW</th><th>Fahrer</th><th>Kunde</th>
                    <th>Auftrags-Nr.</th>
                    <th style={{ textAlign: "right" }}>KM</th>
                    {COSTFIELDS.map((k) => <th key={k} style={{ textAlign: "right" }}>{COSTFIELD_LABELS[k]}</th>)}
                    <th style={{ textAlign: "right" }}>Gesamt</th>
                    <th>Status</th><th>Gutschrift</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {tourenList.length === 0 && (
                    <tr><td colSpan={18} style={{ textAlign: "center", color: TEXT_MUTED, padding: 24 }}>
                      {tourenFilterAktiv ? "Keine Touren für diese Filter." : "Noch keine Touren erfasst."}
                    </td></tr>
                  )}
                  {tourenList.map((t) => {
                    const sc = statusColors(t.status);
                    return (
                      <tr key={t.id} onDoubleClick={() => openEdit(t)} style={{ cursor: "pointer", background: sc.bg }} title="Doppelklick zum Bearbeiten">
                        <td className="mono">{formatDateDMY(t.datum)}</td>
                        <td className="mono">{isoWeek(t.datum) ?? "–"}</td>
                        <td className="mono">{t.lkw}</td>
                        <td>{t.fahrer}</td>
                        <td {...kundeCellProps(t)}>{t.kunde}</td>
                        <td className="mono">{t.auftragsNr}</td>
                        <td className="mono" style={{ textAlign: "right" }}>{t.km ? Number(t.km).toLocaleString("de-DE") : "–"}</td>
                        {COSTFIELDS.map((k) => (
                          <td key={k} className="mono" style={{ textAlign: "right" }}>{euro(t[k])}</td>
                        ))}
                        <td className="mono" style={{ textAlign: "right", fontWeight: 700 }}>{euro(gesamt(t))}</td>
                        <td>
                          <span style={{ color: sc.text, fontSize: 12, fontWeight: 700 }}>
                            {t.status}
                          </span>
                        </td>
                        <td style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          {t.gutschriftNr ? (
                            <span className="mono" title={t.gutschriftDatum ? `vom ${formatDateDMY(t.gutschriftDatum)}` : undefined}>
                              {t.gutschriftNr}
                            </span>
                          ) : "–"}
                          {t.status === "Teilabgerechnet" && (
                            <div style={{ fontSize: 10.5, color: "#0B3D6B" }}>offen {euro(offenBetrag(t))}</div>
                          )}
                        </td>
                        <td>
                          <button className="ghost" onClick={() => openEdit(t)} style={{ padding: "4px 8px" }}>
                            <Pencil size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}

        {tab === "reklamationen" && (
          <div>
            <PageHeading icon={AlertTriangle} title="Reklamationen" />
            <div style={{ fontSize: 12.5, color: TEXT_MUTED, marginBottom: 14 }}>
              Offene, reklamierte und teilabgerechnete Touren, sortiert nach Datum. Bei teilabgerechneten Touren zählt nur der
              noch offene Betrag. Sobald eine Tour auf "Abgerechnet" gesetzt wird, verschwindet sie automatisch aus dieser Liste.
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14, marginBottom: 20 }}>
              {[
                { label: "Offen", stat: reklamationStats.offen },
                { label: "Reklamiert", stat: reklamationStats.reklamiert },
                { label: "Teilabgerechnet (offener Rest)", stat: reklamationStats.teil },
              ].map((k) => (
                <div key={k.label} style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
                  <div style={{ background: MARINE, color: AMBER, fontSize: 11, fontWeight: 600, padding: "8px 14px" }}>
                    {k.label.toUpperCase()}
                  </div>
                  <div style={{ padding: "14px 14px", display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
                    <span className="mono" style={{ fontSize: 22, fontWeight: 600, color: MARINE }}>
                      {k.stat.anzahl} {k.stat.anzahl === 1 ? "Tour" : "Touren"}
                    </span>
                    <span className="mono" style={{ fontSize: 14, fontWeight: 500, color: TEXT_MUTED }}>{euro(k.stat.summe)}</span>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
              <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Datum</th><th>KW</th><th>LKW</th><th>Fahrer</th><th>Kunde</th>
                    <th>Auftrags-Nr.</th>
                    <th style={{ textAlign: "right" }}>KM</th>
                    {COSTFIELDS.map((k) => <th key={k} style={{ textAlign: "right" }}>{COSTFIELD_LABELS[k]}</th>)}
                    <th style={{ textAlign: "right" }}>Gesamt</th>
                    <th>Status</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {reklamationTours.length === 0 && (
                    <tr><td colSpan={17} style={{ textAlign: "center", color: TEXT_MUTED, padding: 24 }}>Keine offenen oder reklamierten Touren.</td></tr>
                  )}
                  {reklamationTours.map((t) => {
                    const sc = statusColors(t.status);
                    return (
                      <tr key={t.id} onDoubleClick={() => openEdit(t)} style={{ cursor: "pointer", background: sc.bg }} title="Doppelklick zum Bearbeiten">
                        <td className="mono">{formatDateDMY(t.datum)}</td>
                        <td className="mono">{isoWeek(t.datum) ?? "–"}</td>
                        <td className="mono">{t.lkw}</td>
                        <td>{t.fahrer}</td>
                        <td {...kundeCellProps(t)}>{t.kunde}</td>
                        <td className="mono">{t.auftragsNr}</td>
                        <td className="mono" style={{ textAlign: "right" }}>{t.km ? Number(t.km).toLocaleString("de-DE") : "–"}</td>
                        {COSTFIELDS.map((k) => (
                          <td key={k} className="mono" style={{ textAlign: "right" }}>{euro(t[k])}</td>
                        ))}
                        <td className="mono" style={{ textAlign: "right", fontWeight: 700 }}>
                          {t.status === "Teilabgerechnet" ? (
                            <>
                              {euro(offenBetrag(t))}
                              <div style={{ fontSize: 10.5, fontWeight: 400 }}>offen von {euro(gesamt(t))}</div>
                            </>
                          ) : euro(gesamt(t))}
                        </td>
                        <td>
                          <span style={{ color: sc.text, fontSize: 12, fontWeight: 700 }}>
                            {t.status}
                          </span>
                          {t.status === "Teilabgerechnet" && formatFelder(t.offenFelder) && (
                            <div style={{ fontSize: 11, color: sc.text }}>fehlt: {formatFelder(t.offenFelder)}</div>
                          )}
                        </td>
                        <td>
                          <button className="ghost" onClick={() => openEdit(t)} style={{ padding: "4px 8px" }}>
                            <Pencil size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}

        {tab === "gutschriften" && (
          <div>
            <PageHeading icon={Receipt} title="Gutschriften-Abgleich" subtitle="Wöchentliche Gutschrift hochladen - Touren werden automatisch über die Auftragsnummer abgeglichen" />

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 24, marginBottom: 20, maxWidth: 640 }}>
              <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>Gutschrift hochladen</div>
              <div style={{ fontSize: 12.5, color: TEXT_MUTED, marginBottom: 16 }}>
                PDF auswählen. Die Beträge werden direkt aus dem Text der PDF gelesen (kein Scan, keine KI) und je
                Auftragsnummer mit den noch nicht abgerechneten Touren verglichen. Es wird noch nichts gespeichert -
                erst nach Prüfung der Vorschau unten per Klick auf "Übernehmen".
              </div>
              <input type="file" accept="application/pdf,.pdf" onChange={handleGutschriftUpload} disabled={gsLoading} />
              {gsLoading && (
                <div style={{ marginTop: 14, fontSize: 13, color: MARINE, display: "flex", alignItems: "center", gap: 8 }}>
                  <Loader2 size={15} /> Lese Gutschrift aus …
                </div>
              )}
              {gsError && (
                <div style={{ marginTop: 14, fontSize: 12.5, color: DANGER, background: DANGER_BG, borderRadius: 8, padding: "10px 14px" }}>
                  {gsError}
                </div>
              )}
              {gsResult && (
                <div style={{ marginTop: 14, fontSize: 12.5, color: SUCCESS, background: "#E7F6EF", borderRadius: 8, padding: "10px 14px" }}>
                  Übernommen: {gsResult.abgerechnet} von {gsResult.anzahl} Positionen abgerechnet bzw. teilabgerechnet.
                  {(gsResult.differenz + gsResult.mehrdeutig + gsResult.nichtGefunden) > 0 && (
                    <> {gsResult.differenz + gsResult.mehrdeutig + gsResult.nichtGefunden} weitere stehen jetzt in der Prüfliste unten.</>
                  )}
                </div>
              )}
            </div>

            {gsPreview && (() => {
              const pos = gsPreview.positionen;
              const counts = {
                abgerechnet: pos.filter((p) => p.status === "abgerechnet" || p.status === "teilabgerechnet"),
                differenz: pos.filter((p) => p.status === "differenz"),
                mehrdeutig: pos.filter((p) => p.status === "mehrdeutig"),
                nicht_gefunden: pos.filter((p) => p.status === "nicht_gefunden"),
              };
              const blockiert = gsPreview.meta.summenAbweichung;
              return (
                <div style={{ marginBottom: 28 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>
                    Vorschau: {gsPreview.meta.dateiname}
                    {gsPreview.meta.belegNr && <span style={{ color: TEXT_MUTED, fontWeight: 500 }}> · Gutschrift-Nr. {gsPreview.meta.belegNr}</span>}
                    {gsPreview.meta.rgDatum && <span style={{ color: TEXT_MUTED, fontWeight: 500 }}> · {formatDateDMY(gsPreview.meta.rgDatum)}</span>}
                  </div>

                  <div style={{
                    fontSize: 12.5, borderRadius: 8, padding: "10px 14px", marginBottom: 14,
                    background: blockiert ? DANGER_BG : "#E7F6EF", color: blockiert ? DANGER : SUCCESS,
                  }}>
                    {blockiert ? (
                      <>
                        ⚠ Eigenkontrolle fehlgeschlagen: Summe der erkannten Positionen ({euro(gsPreview.meta.parsedSumme)}) weicht von der
                        im Dokument ausgewiesenen Endsumme ({euro(gsPreview.meta.dokumentSumme)}) ab. "Übernehmen" ist deshalb deaktiviert -
                        bitte die Datei prüfen oder zur Kontrolle weitergeben, statt die Werte blind zu übernehmen.
                      </>
                    ) : gsPreview.meta.dokumentSumme !== null ? (
                      <>✓ Eigenkontrolle ok: Summe der erkannten Positionen entspricht der Endsumme im Dokument ({euro(gsPreview.meta.dokumentSumme)}).</>
                    ) : (
                      <>Hinweis: Endsumme konnte im Dokument nicht gefunden werden - bitte Summe ({euro(gsPreview.meta.parsedSumme)}) einmal gegen die Gutschrift prüfen.</>
                    )}
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 16 }}>
                    {[
                      { key: "abgerechnet", label: "Wird (teil-)abgerechnet", color: SUCCESS },
                      { key: "differenz", label: "Differenz", color: DANGER },
                      { key: "mehrdeutig", label: "Mehrdeutig", color: AMBER_DARK },
                      { key: "nicht_gefunden", label: "Nicht gefunden", color: TEXT_MUTED },
                    ].map((k) => (
                      <div key={k.key} style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 10, padding: "12px 14px" }}>
                        <div style={{ fontSize: 10.5, color: TEXT_MUTED, fontWeight: 600, marginBottom: 4 }}>{k.label.toUpperCase()}</div>
                        <div className="mono" style={{ fontSize: 19, fontWeight: 700, color: k.color }}>{counts[k.key].length}</div>
                      </div>
                    ))}
                  </div>

                  <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden", marginBottom: 14 }}>
                    <div style={{ overflowX: "auto" }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Status</th><th>Auftrags-Nr.</th><th>Kunde (Gutschrift)</th>
                            <th style={{ textAlign: "right" }}>Betrag Gutschrift</th>
                            <th style={{ textAlign: "right" }}>Betrag Tour</th>
                            <th style={{ textAlign: "right" }}>Differenz</th>
                            <th>Hinweis</th><th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {pos.map((p, i) => (
                            <tr key={i}
                              onDoubleClick={() => openEditFromPreview(p)}
                              style={p.tourId ? { cursor: "pointer" } : undefined}
                              title={p.tourId ? "Doppelklick zum Bearbeiten der Tour" : undefined}>
                              <td><GutschriftStatusBadge status={p.status} /></td>
                              <td className="mono">{p.orderNr}</td>
                              <td>{p.kunde}</td>
                              <td className="mono" style={{ textAlign: "right" }}>{euro(p.betrag)}</td>
                              <td className="mono" style={{ textAlign: "right" }}>{p.betragTour === null ? "–" : euro(p.betragTour)}</td>
                              <td className="mono" style={{ textAlign: "right", color: p.differenz && Math.abs(p.differenz) > 0.01 ? DANGER : TEXT_MUTED }}>
                                {p.differenz === null ? "–" : euro(p.differenz)}
                              </td>
                              <td style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                                {p.manuell && p.status === "teilabgerechnet" && (
                                  <span style={{ color: "#0B3D6B", fontWeight: 600 }}>
                                    Teilgutschrift - offen bleibt {euro(p.offen?.betrag)}{formatFelder(p.offen?.felder) ? ` (${formatFelder(p.offen.felder)})` : ""}
                                  </span>
                                )}
                                {p.manuell && p.status === "differenz" && (
                                  <span style={{ color: DANGER, fontWeight: 600 }}>
                                    Zugeordnet ({p.tourIds.length} Tour{p.tourIds.length > 1 ? "en" : ""}) - Differenz bitte über den Stift prüfen
                                  </span>
                                )}
                                {p.manuell && p.status === "abgerechnet" && (
                                  <span style={{ color: MARINE, fontWeight: 600 }}>
                                    Manuell zugewiesen: {p.tourIds.length} Tour{p.tourIds.length > 1 ? "en" : ""}
                                    {p.differenz && Math.abs(p.differenz) > 0.01 ? " (Differenz ausgebucht)" : ""}
                                  </span>
                                )}
                                {!p.manuell && p.status === "differenz" && (
                                  p.fehlend && formatFelder(p.fehlend)
                                    ? <>Fehlt laut Gutschrift: <b style={{ color: DANGER }}>{formatFelder(p.fehlend)}</b> - über "Zuweisen" als Teilgutschrift übernehmen</>
                                    : <>Betrag weicht ab - über "Zuweisen" prüfen</>
                                )}
                                {!p.manuell && p.status === "mehrdeutig" && `${p.kandidatenAnzahl} offene Touren mit dieser Nr. - über "Zuweisen" auswählen`}
                                {!p.manuell && p.status === "nicht_gefunden" && "Keine offene Tour mit dieser Auftragsnummer - über \"Zuweisen\" manuell suchen"}
                              </td>
                              <td style={{ whiteSpace: "nowrap" }}>
                                {p.tourId && (
                                  <button className="ghost" style={{ padding: "4px 8px" }} onClick={() => openEditFromPreview(p)} title="Tour bearbeiten">
                                    <Pencil size={13} />
                                  </button>
                                )}
                                {(p.status !== "abgerechnet" || p.manuell) && (
                                  <button className="ghost" style={{ padding: "4px 8px", marginLeft: 4 }} onClick={() => openZuweisenPreview(p, i)} title="Tour(en) manuell dieser Position zuweisen">
                                    <Link2 size={13} /> {p.manuell ? "Ändern" : "Zuweisen"}
                                  </button>
                                )}
                                {p.manuell && (
                                  <button className="ghost" style={{ padding: "4px 8px", marginLeft: 4 }} onClick={() => undoZuweisenPreview(i)} title="Manuelle Zuweisung aufheben">
                                    <Undo2 size={13} />
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <button className="primary" disabled={blockiert || gsApplying} onClick={handleGutschriftApply} style={(blockiert || gsApplying) ? { opacity: 0.6, cursor: "default" } : undefined}>
                    <CheckCircle2 size={15} /> {gsApplying ? "Übernehme …" : `Übernehmen (${counts.abgerechnet.reduce((n, p) => n + (p.tourIds && p.tourIds.length ? p.tourIds.length : p.tourId ? 1 : 0), 0)} Touren werden (teil-)abgerechnet)`}
                  </button>
                </div>
              );
            })()}

            {(() => {
              // Prüflisten-Tabelle, getrennt nach laufendem Abgleich und Nacherfassung
              const renderListe = (rows, leer) => (
              <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Status</th><th>Auftrags-Nr.</th><th>Kunde</th>
                        <th style={{ textAlign: "right" }}>Betrag Gutschrift</th>
                        <th style={{ textAlign: "right" }}>Betrag Tour</th>
                        <th style={{ textAlign: "right" }}>Differenz</th>
                        <th>Gutschrift</th><th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {gsReviewLoading && (
                        <tr><td colSpan={8} style={{ textAlign: "center", color: TEXT_MUTED, padding: 24 }}>Lade …</td></tr>
                      )}
                      {!gsReviewLoading && rows.length === 0 && (
                        <tr><td colSpan={8} style={{ textAlign: "center", color: TEXT_MUTED, padding: 24 }}>{leer}</td></tr>
                      )}
                      {rows.map((r) => (
                        <tr
                          key={r.id}
                          onDoubleClick={() => (r.tour_id ? openEditFromGutschrift(r) : openZuweisenReview(r))}
                          style={{ cursor: "pointer" }}
                          title={r.tour_id ? "Doppelklick zum Bearbeiten der Tour" : "Doppelklick, um Tour(en) manuell zuzuweisen"}
                        >
                          <td><GutschriftStatusBadge status={r.status} /></td>
                          <td className="mono">{r.order_nr}</td>
                          <td>{r.kunde_gutschrift}</td>
                          <td className="mono" style={{ textAlign: "right" }}>{euro(r.betrag_gutschrift)}</td>
                          <td className="mono" style={{ textAlign: "right" }}>{r.betrag_tour === null ? "–" : euro(r.betrag_tour)}</td>
                          <td className="mono" style={{ textAlign: "right", color: DANGER }}>{r.differenz === null ? "–" : euro(r.differenz)}</td>
                          <td style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                            {r.gutschrift_imports?.beleg_nr || "–"}{r.gutschrift_imports?.rg_datum ? ` · ${formatDateDMY(r.gutschrift_imports.rg_datum)}` : ""}
                          </td>
                          <td style={{ display: "flex", gap: 4, whiteSpace: "nowrap" }}>
                            <button className="ghost" style={{ padding: "4px 8px" }} onClick={() => openZuweisenReview(r)} title="Tour(en) manuell zuweisen oder als Teilgutschrift übernehmen - Touren bekommen die Gutschrift-Nr.">
                              <Link2 size={13} /> Zuweisen
                            </button>
                            {r.tour_id && (
                              <button className="ghost" style={{ padding: "4px 8px" }} onClick={() => openEditFromGutschrift(r)} title="Tour bearbeiten">
                                <Pencil size={13} />
                              </button>
                            )}
                            <button className="ghost" style={{ padding: "4px 8px" }} onClick={() => handleGutschriftErledigt(r.id)} title="Ohne Buchung als erledigt markieren (z. B. Position gehört nicht zu uns) - Tour bleibt unverändert, bekommt keine Gutschrift-Nr.">
                              <CheckCircle2 size={13} /> Erledigt
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              );
              return (
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Prüfliste (offene Differenzen aus allen Imports)</div>
                  {gsReviewError && (
                    <div style={{ fontSize: 12.5, color: DANGER, background: DANGER_BG, borderRadius: 8, padding: "10px 14px", marginBottom: 12 }}>
                      {gsReviewError}
                    </div>
                  )}
                  {renderListe(gsReview, "Keine offenen Differenzen - alles geprüft.")}
                </div>
              );
            })()}
          </div>
        )}

        {tab === "fuhrpark" && (
          <div>
            <PageHeading icon={Gauge} title="Fuhrpark" subtitle="Kosten je LKW: Tanken, Maut, Werkstatt & Teile, Leasing/Miete, Versicherung, Steuer, Telematik, Fahrer, Gemeinkosten und Factoring – einzeln und zusammen" />
            <Fuhrpark fleet={fleet} drivers={drivers} tours={tours} wochenKm={einsatzHistory} umsatzVon={gesamt} reiter={fuhrparkReiter} onReiter={setFuhrparkReiter} />
          </div>
        )}

        {tab === "eingang" && (
          <div>
            <PageHeading icon={Inbox} title="Frachtbrief-Eingang" subtitle="Brief anklicken - Maske wird ausgefüllt, rechts das Original zum Vergleichen. Prüfen, speichern, nächster." />
            <FrachtbriefEingang
              drivers={drivers} fleet={fleet} tours={tours}
              formular={neueTourCard}
              aktiveId={eingangRow ? eingangRow.id : null}
              formFrei={!tourStarted}
              reloadToken={eingangReload}
              onTourAnlegen={startTourFromEingang}
              onCountChange={setEingangNeu}
            />
          </div>
        )}

        {tab === "neu" && (
          <div>
          <PageHeading icon={PlusCircle} title="Neue Tour erfassen" />
          <div style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
          {neueTourCard}

          <div style={{ display: "flex", flexWrap: "wrap", gap: 16, flex: "2 1 600px" }}>
            <RatesInfoBox />

            <div style={{ flex: "1 1 260px", minWidth: 240, background: CARD, border: `1px solid ${BORDER}`, borderTop: `3px solid ${SUCCESS}`, borderRadius: 12, padding: 18 }}>
              <InfoBoxHeader icon={Fuel} badgeBg={SUCCESS} iconColor="#fff" title="Diesel-Index" />
              <div style={{ fontSize: 11, color: TEXT_MUTED, marginBottom: 10, marginTop: -4 }}>monatlich von Contargo</div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
                <div>
                  <label style={{ marginBottom: 2 }}>Monat</label>
                  <select value={diMonat} onChange={(e) => setDiMonat(Number(e.target.value))}>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ marginBottom: 2 }}>Jahr</label>
                  <input type="number" value={diJahr} onChange={(e) => setDiJahr(e.target.value)} />
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-end", marginBottom: 12 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ marginBottom: 2 }}>Betrag (€)</label>
                  <input type="number" step="0.001" value={diBetrag} onChange={(e) => setDiBetrag(e.target.value)} />
                </div>
                <button className="primary" style={{ padding: "7px 10px" }} onClick={addDieselIndex}>
                  <PlusCircle size={14} />
                </button>
              </div>

              {dieselIndex.length === 0 && (
                <div style={{ fontSize: 12, color: TEXT_MUTED }}>Noch keine Werte erfasst.</div>
              )}
              {dieselIndex.length > 0 && (
                <table>
                  <thead>
                    <tr><th>Monat</th><th>Jahr</th><th style={{ textAlign: "right" }}>Betrag</th><th></th></tr>
                  </thead>
                  <tbody>
                    {dieselIndex
                      .slice()
                      .sort((a, b) => (b.jahr * 100 + b.monat) - (a.jahr * 100 + a.monat))
                      .map((d) => {
                        const confirming = confirmDeleteDiesel === d.id;
                        return (
                          <tr key={d.id}>
                            <td style={{ fontSize: 12, padding: "6px 4px" }}>{MONTHS[d.monat - 1]}</td>
                            <td className="mono" style={{ fontSize: 12, padding: "6px 4px" }}>{d.jahr}</td>
                            <td className="mono" style={{ fontSize: 12, padding: "6px 4px", textAlign: "right" }}>{euro(d.betrag)}</td>
                            <td style={{ padding: "6px 0 6px 4px" }}>
                              {!confirming && (
                                <button className="ghost" style={{ padding: "3px 6px" }} onClick={() => setConfirmDeleteDiesel(d.id)}>
                                  <Trash2 size={12} />
                                </button>
                              )}
                              {confirming && (
                                <div style={{ display: "flex", gap: 4 }}>
                                  <button className="ghost" style={{ padding: "3px 6px", fontSize: 11 }} onClick={() => setConfirmDeleteDiesel(null)}>
                                    Nein
                                  </button>
                                  <button className="primary" style={{ padding: "3px 6px", fontSize: 11, background: DANGER, color: "#fff" }}
                                    onClick={() => { persistDieselIndex(dieselIndex.filter((x) => x.id !== d.id)); setConfirmDeleteDiesel(null); }}>
                                    Löschen
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          </div>
          </div>
        )}

        {tab === "suche" && (
          <div>
            <PageHeading icon={SearchIcon} title="Suche" />
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18, marginBottom: 18 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
                <div>
                  <label>Tournummer</label>
                  <input value={search.nr} onChange={(e) => setSearch({ ...search, nr: e.target.value })} placeholder="auch Teilzeichen" />
                </div>
                <div>
                  <label>Container-Nr.</label>
                  <input value={search.containerNr} onChange={(e) => setSearch({ ...search, containerNr: e.target.value })} placeholder="auch Teilzeichen" />
                </div>
                <div>
                  <label>Kunde</label>
                  <input value={search.kunde} onChange={(e) => setSearch({ ...search, kunde: e.target.value })} placeholder="auch Teilzeichen" />
                </div>
                <div>
                  <label>PLZ</label>
                  <input value={search.plz} onChange={(e) => setSearch({ ...search, plz: e.target.value })} placeholder="auch Teilzeichen" />
                </div>
                <div>
                  <label>Ort</label>
                  <input value={search.ort} onChange={(e) => setSearch({ ...search, ort: e.target.value })} placeholder="auch Teilzeichen" />
                </div>
                <div>
                  <label>LKW</label>
                  <select value={search.lkw} onChange={(e) => setSearch({ ...search, lkw: e.target.value })}>
                    <option value="">Alle</option>
                    {fleet.map((f) => <option key={f.plate} value={f.plate}>{f.plate}</option>)}
                  </select>
                </div>
                <div>
                  <label>Status</label>
                  <select value={search.status} onChange={(e) => setSearch({ ...search, status: e.target.value })}>
                    <option value="">Alle</option>
                    <option>Offen</option><option>Reklamiert</option><option>Teilabgerechnet</option><option>Abgerechnet</option>
                  </select>
                </div>
              </div>
              <button className="ghost" style={{ marginTop: 10 }}
                onClick={() => setSearch({ nr: "", containerNr: "", kunde: "", plz: "", ort: "", lkw: "", status: "" })}>
                Filter zurücksetzen
              </button>
            </div>

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
              <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Datum</th><th>KW</th><th>LKW</th><th>Kunde</th><th>Auftrags-Nr.</th><th>Container-Nr.</th><th>PLZ</th><th>Ort</th>
                    <th style={{ textAlign: "right" }}>KM</th>
                    {COSTFIELDS.map((k) => <th key={k} style={{ textAlign: "right" }}>{COSTFIELD_LABELS[k]}</th>)}
                    <th style={{ textAlign: "right" }}>Gesamt</th><th>Status</th><th>Gutschrift</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {searchResults.length === 0 && (
                    <tr><td colSpan={20} style={{ textAlign: "center", color: TEXT_MUTED, padding: 24 }}>
                      {Object.values(search).some(Boolean) ? "Keine Treffer." : "Mindestens ein Suchfeld ausfüllen."}
                    </td></tr>
                  )}
                  {searchResults.map((t) => {
                    const sc = statusColors(t.status);
                    return (
                      <tr key={t.id} onDoubleClick={() => openEdit(t)} style={{ cursor: "pointer", background: sc.bg }} title="Doppelklick zum Bearbeiten">
                        <td className="mono">{formatDateDMY(t.datum)}</td>
                        <td className="mono">{isoWeek(t.datum) ?? "–"}</td>
                        <td className="mono">{t.lkw}</td>
                        <td {...kundeCellProps(t)}>{t.kunde}</td>
                        <td className="mono">{t.auftragsNr}</td>
                        <td className="mono">{t.containerNr}</td>
                        <td className="mono">{t.plz}</td>
                        <td>{t.ort}</td>
                        <td className="mono" style={{ textAlign: "right" }}>{t.km ? Number(t.km).toLocaleString("de-DE") : "–"}</td>
                        {COSTFIELDS.map((k) => (
                          <td key={k} className="mono" style={{ textAlign: "right" }}>{euro(t[k])}</td>
                        ))}
                        <td className="mono" style={{ textAlign: "right", fontWeight: 700 }}>{euro(gesamt(t))}</td>
                        <td><span style={{ color: sc.text, fontSize: 12, fontWeight: 700 }}>{t.status}</span></td>
                        <td style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          {t.gutschriftNr ? (
                            <span className="mono" title={t.gutschriftDatum ? `vom ${formatDateDMY(t.gutschriftDatum)}` : undefined}>
                              {t.gutschriftNr}
                            </span>
                          ) : "–"}
                          {t.status === "Teilabgerechnet" && (
                            <div style={{ fontSize: 10.5, color: "#0B3D6B" }}>offen {euro(offenBetrag(t))}</div>
                          )}
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 4 }}>
                            <button className="ghost" onClick={() => openEdit(t)} style={{ padding: "4px 8px" }} title="Bearbeiten">
                              <Pencil size={13} />
                            </button>
                            {quickStatusId === t.id ? (
                              <select autoFocus value={t.status} style={{ width: 130 }}
                                onChange={(e) => quickChangeStatus(t.id, e.target.value)}
                                onBlur={() => setQuickStatusId(null)}>
                                <option>Offen</option><option>Reklamiert</option><option>Abgerechnet</option>
                              </select>
                            ) : t.betragGutgeschrieben != null ? null : (
                              <button className="ghost" onClick={() => setQuickStatusId(t.id)} style={{ padding: "4px 8px" }} title="Status ändern">
                                <RefreshCw size={13} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}

        {tab === "einsatz" && (
          <div>
            <PageHeading icon={CalendarClock} title="Einsatzplan" />
            <div style={{ display: "flex", alignItems: "flex-end", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
              <div>
                <label>Jahr</label>
                <input type="number" style={{ width: 100 }} value={epJahr} onChange={(e) => setEpJahr(Number(e.target.value))} />
              </div>
              <div>
                <label>Kalenderwoche</label>
                <input type="number" min="1" max="53" style={{ width: 100 }} value={epKw} onChange={(e) => setEpKw(Number(e.target.value))} />
              </div>
              <button className="ghost" title="Vorherige Woche" onClick={() => shiftWeek(-1)}>◀</button>
              <button className="ghost" title="Nächste Woche" onClick={() => shiftWeek(1)}>▶</button>
              <button className="ghost" onClick={() => { setEpJahr(isoWeekYear(today)); setEpKw(isoWeek(today)); }}>
                Aktuelle Woche
              </button>
              <button className="primary" disabled={!epDirty || epSaving} onClick={saveEinsatzWeek}
                style={!epDirty || epSaving ? { opacity: 0.5, cursor: "default" } : undefined}>
                <Save size={14} /> {epSaving ? "Speichert …" : "Speichern"}
              </button>
              <button className="ghost" disabled={rcSyncing} onClick={syncKmFromRoutecontrol}
                title="Tachostände dieser Woche aus routecontrol abrufen und als Ende-KM eintragen"
                style={rcSyncing ? { opacity: 0.6, cursor: "default" } : undefined}>
                {rcSyncing ? <Loader2 size={14} /> : <RefreshCw size={14} />}{" "}
                {rcSyncing ? "Hole KM-Stände …" : "KM aus routecontrol holen"}
              </button>
              {epDirty && !epSaving && (
                <span style={{ fontSize: 12, color: AMBER_DARK, fontWeight: 500 }}>
                  Ungespeicherte Änderungen – bitte speichern, bevor du die Woche wechselst.
                </span>
              )}
              {weeksWithData.length > 0 && (
                <div>
                  <label>Frühere Woche öffnen</label>
                  <select value="" style={{ width: 200 }}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const [j, w] = e.target.value.split("-").map(Number);
                      setEpJahr(j); setEpKw(w);
                    }}>
                    <option value="">Woche wählen …</option>
                    {weeksWithData.map((w) => (
                      <option key={`${w.jahr}-${w.kw}`} value={`${w.jahr}-${w.kw}`}>
                        KW {w.kw}/{w.jahr}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {(rcMsg || rcLast) && (
              <div style={{ fontSize: 12.5, marginTop: -6, marginBottom: 14, display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center" }}>
                {rcMsg && (
                  <span style={{ color: rcMsg.type === "ok" ? "#1E7B3C" : "#B42318", fontWeight: 500 }}>
                    {rcMsg.text}
                  </span>
                )}
                {rcLast && (
                  <span style={{ color: TEXT_MUTED }}>
                    Letzter routecontrol-Abgleich:{" "}
                    {new Date(rcLast.created_at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })} Uhr
                    {" "}({rcLast.ausloeser === "zeitplan" ? "automatisch" : "manuell"})
                    {rcLast.ok ? " ✓" : <span style={{ color: "#B42318" }}> – fehlgeschlagen{rcLast.fehler ? `: ${rcLast.fehler}` : ""}</span>}
                  </span>
                )}
              </div>
            )}

            {fleet.length === 0 && (
              <div style={{ fontSize: 13, color: TEXT_MUTED }}>Erst unter "Stammdaten" Fahrzeuge anlegen.</div>
            )}

            {fleet.length > 0 && (
              <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
                <div style={{ overflowX: "auto" }}>
                <table>
                  <thead>
                    <tr>
                      <th>LKW</th><th>Fahrer diese Woche</th><th style={{ width: 140 }}>Status</th>
                      <th style={{ width: 110 }}>Start-KM</th><th style={{ width: 110 }}>Ende-KM</th><th style={{ width: 100 }}>Wochen-KM</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fleetImZeitraum(wocheVon(epJahr, epKw), wocheBis(epJahr, epKw)).map((f) => {
                      const draft = epDraft[f.plate] || { fahrer: "", status: "Aktiv", endKm: "" };
                      const inactiveRow = draft.status !== "Aktiv";
                      const startKm = computeStartKm(epJahr, epKw, f.plate);
                      const endKm = draft.endKm !== undefined && draft.endKm !== "" ? Number(draft.endKm) : null;
                      const wochenKm = startKm !== null && endKm !== null ? endKm - startKm : null;
                      return (
                        <tr key={f.plate} style={inactiveRow ? { background: "#F2F3F5" } : undefined}>
                          <td className="mono" style={{ fontWeight: 500 }}>{f.plate}</td>
                          <td>
                            <select
                              value={draft.fahrer}
                              onChange={(e) => setEpDraftField(f.plate, "fahrer", e.target.value)}
                            >
                              <option value="">{f.driver ? `Standard: ${f.driver}` : "– auswählen –"}</option>
                              {fahrerOptionenFuer(toLocalISODate(isoWeekMonday(epJahr, epKw)), toLocalISODate(new Date(isoWeekMonday(epJahr, epKw).getTime() + 6 * 86400000)), draft.fahrer).map((name) => <option key={name} value={name}>{name}</option>)}
                            </select>
                          </td>
                          <td>
                            <select value={draft.status} onChange={(e) => setEpDraftField(f.plate, "status", e.target.value)}
                              title="Status des LKW in dieser Woche. Urlaub/Krank des Fahrers unten unter Abwesenheiten eintragen.">
                              <option value="Aktiv">Aktiv</option>
                              <option value="Inaktiv">Steht (kein Einsatz)</option>
                              {(draft.status === "Urlaub" || draft.status === "Krank") && <option value={draft.status}>{draft.status} (alt)</option>}
                            </select>
                          </td>
                          <td className="mono" style={{ fontSize: 12.5, color: TEXT_MUTED, padding: "8px 10px" }}>
                            {startKm !== null ? startKm.toLocaleString("de-DE") : "–"}
                          </td>
                          <td>
                            <input
                              type="number"
                              value={draft.endKm}
                              onChange={(e) => setEpDraftField(f.plate, "endKm", e.target.value)}
                            />
                          </td>
                          <td className="mono" style={{ fontSize: 12.5, padding: "8px 10px" }}>
                            {wochenKm !== null ? wochenKm.toLocaleString("de-DE") + " km" : "–"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </div>
            )}
            <div style={{ fontSize: 12, color: TEXT_MUTED, marginTop: 12, marginBottom: 24 }}>
              Änderungen an Fahrer, Status oder Ende-KM werden erst mit Klick auf "Speichern" übernommen.
              Die Ende-KM werden jeden Abend um 23:59 Uhr automatisch aus routecontrol (Tachostand) übernommen –
              mit "KM aus routecontrol holen" jederzeit auch sofort für die angezeigte Woche.
              Bleibt das Fahrer-Feld leer, greift in "Neue Tour" der Standard-Fahrer aus den Stammdaten.
            </div>

            <Abwesenheiten fahrerNamen={driverOptions} jahr={epJahr} kw={epKw} tours={tours} />

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Frühere Wochen</div>
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
              <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Woche</th><th>LKW</th><th>Fahrer</th><th>Status</th>
                    <th style={{ textAlign: "right" }}>Start-KM</th><th style={{ textAlign: "right" }}>Ende-KM</th>
                    <th style={{ textAlign: "right" }}>Wochen-KM</th>
                  </tr>
                </thead>
                <tbody>
                  {einsatzHistory.length === 0 && (
                    <tr><td colSpan={7} style={{ textAlign: "center", color: TEXT_MUTED, padding: 24 }}>Noch keine Wochen erfasst.</td></tr>
                  )}
                  {einsatzHistory.map((e) => {
                    const active = e.jahr === epJahr && e.kw === epKw;
                    return (
                      <tr key={`${e.jahr}-${e.kw}-${e.lkw}`} onClick={() => { setEpJahr(e.jahr); setEpKw(e.kw); }}
                        style={{ cursor: "pointer", background: active ? WARN_BG : undefined }} title="Diese Woche oben anzeigen">
                        <td className="mono">KW {e.kw}/{e.jahr}</td>
                        <td className="mono">{e.lkw}</td>
                        <td>{e.fahrer || "–"}</td>
                        <td>{e.status === "Inaktiv" ? "Steht" : e.status || "–"}</td>
                        <td className="mono" style={{ textAlign: "right", color: TEXT_MUTED }}>
                          {e.startKmVal !== null ? e.startKmVal.toLocaleString("de-DE") : "–"}
                        </td>
                        <td className="mono" style={{ textAlign: "right" }}>
                          {e.endKmVal !== null ? e.endKmVal.toLocaleString("de-DE") : "–"}
                        </td>
                        <td className="mono" style={{ textAlign: "right", color: e.wochenKm !== null && e.wochenKm < 0 ? DANGER : TEXT }}>
                          {e.wochenKm !== null ? e.wochenKm.toLocaleString("de-DE") + " km" : "–"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}

        {tab === "wochenkontrolle" && (
          <div>
            <PageHeading icon={ListChecks} title="Wochen-Kontrolle" />
            <div style={{ display: "flex", alignItems: "flex-end", gap: 12, marginBottom: 8, flexWrap: "wrap" }}>
              <div>
                <label>Jahr</label>
                <input type="number" style={{ width: 100 }} value={epJahr} onChange={(e) => setEpJahr(Number(e.target.value))} />
              </div>
              <div>
                <label>Kalenderwoche</label>
                <input type="number" min="1" max="53" style={{ width: 100 }} value={epKw} onChange={(e) => setEpKw(Number(e.target.value))} />
              </div>
              <button className="ghost" title="Vorherige Woche" onClick={() => shiftWeek(-1)}>◀</button>
              <button className="ghost" title="Nächste Woche" onClick={() => shiftWeek(1)}>▶</button>
              <button className="ghost" onClick={() => { setEpJahr(isoWeekYear(today)); setEpKw(isoWeek(today)); }}>
                Aktuelle Woche
              </button>
            </div>

            <div style={{ fontSize: 12.5, color: TEXT_MUTED, marginBottom: 16 }}>
              KW {epKw}/{epJahr} ({formatDateShort(isoWeekMonday(epJahr, epKw))} – {formatDateShort(new Date(isoWeekMonday(epJahr, epKw).getTime() + 6 * 86400000))})
              &nbsp;· reine Kontrollansicht – hier wird nichts gespeichert, Doppelklick auf eine Zeile öffnet die Tour zum Bearbeiten.
            </div>

            {fleet.length === 0 && (
              <div style={{ fontSize: 13, color: TEXT_MUTED }}>Erst unter "Stammdaten" Fahrzeuge anlegen.</div>
            )}

            <div style={{ display: "grid", gap: 16 }}>
              {wochenBloecke.map((b) => {
                const inactive = b.status !== "Aktiv";
                const keineTouren = !inactive && b.touren.length === 0;
                return (
                  <div key={b.plate} style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden", opacity: inactive ? 0.65 : 1 }}>
                    <div style={{
                      display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8,
                      padding: "12px 16px", background: lkwBlockColor(b.plate), borderBottom: `1px solid ${BORDER}`,
                    }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        <span className="mono" style={{ fontSize: 14, fontWeight: 600 }}>{b.plate}</span>
                        <span style={{ fontSize: 12.5, color: TEXT_MUTED }}>{b.fahrer || "– kein Fahrer zugeordnet –"}</span>
                        <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          Start-KM <span className="mono" style={{ color: TEXT, fontWeight: 500 }}>{b.startKm !== null ? b.startKm.toLocaleString("de-DE") : "–"}</span>
                        </span>
                        <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          Ende-KM <span className="mono" style={{ color: TEXT, fontWeight: 500 }}>{b.endKm !== null ? b.endKm.toLocaleString("de-DE") : "–"}</span>
                        </span>
                        <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          KM-Woche <span className="mono" style={{ color: TEXT, fontWeight: 500 }}>{b.wochenKm !== null ? b.wochenKm.toLocaleString("de-DE") + " km" : "–"}</span>
                        </span>
                        <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          Einsatztage <span className="mono" style={{ color: TEXT, fontWeight: 500 }}>{b.einsatztage}</span>
                        </span>
                        <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          Ø pro Tag <span className="mono" style={{ color: TEXT, fontWeight: 500 }}>{euro(b.proTag)}</span>
                        </span>
                        <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>
                          Ø pro km <span className="mono" style={{ color: TEXT, fontWeight: 500 }}>{b.wochenKm > 0 ? euro(b.summe / b.wochenKm) + "/km" : "–"}</span>
                        </span>
                        {inactive && (
                          <span style={{ background: "#EDEFF2", color: TEXT_MUTED, fontSize: 11, fontWeight: 600, padding: "3px 9px", borderRadius: 20 }}>
                            {b.status === "Inaktiv" ? "Steht" : b.status}
                          </span>
                        )}
                        {keineTouren && (
                          <span style={{ background: WARN_BG, color: AMBER_DARK, fontSize: 11, fontWeight: 600, padding: "3px 9px", borderRadius: 20 }}>
                            Keine Touren erfasst
                          </span>
                        )}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                        <span style={{ fontSize: 12.5, color: TEXT_MUTED }}>
                          {b.touren.length} {b.touren.length === 1 ? "Tour" : "Touren"}
                        </span>
                        <span className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{euro(b.summe)}</span>
                      </div>
                    </div>
                    {b.touren.length > 0 && (
                      <div style={{ overflowX: "auto" }}>
                        {/* table-layout:fixed + feste Spaltenbreiten (colgroup): ohne das berechnet
                            jede Block-Tabelle ihre Spaltenbreiten unabhängig vom Inhalt - lange Werte
                            (z. B. Kunde "Gadot Germany") verschieben dann die Spalten eines Blocks
                            gegenüber den anderen Blöcken ("Spalten verrutscht" zwischen den LKW-Blöcken). */}
                        <table style={{ minWidth: 1400, tableLayout: "fixed", width: "100%" }}>
                          <colgroup>
                            <col style={{ width: "7%" }} />
                            <col style={{ width: "10%" }} />
                            <col style={{ width: "8%" }} />
                            <col style={{ width: "4%" }} />
                            <col style={{ width: "9%" }} />
                            <col style={{ width: "5%" }} />
                            <col style={{ width: "5%" }} />
                            <col style={{ width: "4%" }} />
                            <col style={{ width: "6%" }} />
                            <col style={{ width: "4%" }} />
                            <col style={{ width: "4%" }} />
                            <col style={{ width: "5%" }} />
                            <col style={{ width: "5%" }} />
                            <col style={{ width: "5%" }} />
                            <col style={{ width: "5%" }} />
                            <col style={{ width: "7%" }} />
                            <col style={{ width: "7%" }} />
                          </colgroup>
                          <thead>
                            <tr>
                              <th style={{ whiteSpace: "nowrap" }}>Datum</th>
                              <th style={ellipsisCell}>Kunde</th>
                              <th style={ellipsisCell}>Auftrags-Nr.</th>
                              <th style={{ whiteSpace: "nowrap" }}>PLZ</th>
                              <th style={ellipsisCell}>Ort</th>
                              <th style={{ whiteSpace: "nowrap" }}>Ankunft</th>
                              <th style={{ whiteSpace: "nowrap" }}>Abfahrt</th>
                              <th style={{ textAlign: "right", whiteSpace: "nowrap" }}>KM</th>
                              {COSTFIELDS.map((k) => (
                                <th key={k} style={{ textAlign: "right", whiteSpace: "nowrap" }}>{COSTFIELD_LABELS[k]}</th>
                              ))}
                              <th style={{ textAlign: "right", whiteSpace: "nowrap" }}>Gesamt</th>
                              <th style={{ whiteSpace: "nowrap" }}>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {b.touren.map((t) => {
                              const sc = statusColors(t.status);
                              // Jeder zweite Fahrtag (nicht Kalendertag) in dunklem Grün, dazwischen schwarz
                              const tagGruen = (b.tagNr[t.datum] || 0) % 2 === 1;
                              return (
                                <tr key={t.id} onDoubleClick={() => openEdit(t)} style={{ cursor: "pointer", background: sc.bg, ...(tagGruen ? { color: "#0A6B1F", fontWeight: 600 } : {}) }} title="Doppelklick zum Bearbeiten">
                                  <td className="mono" style={{ whiteSpace: "nowrap" }}>{formatDateDMY(t.datum)}</td>
                                  <td className="ellipsis" style={{ ...ellipsisCell, ...(t.andererAuftraggeber ? { color: OTHER_CLIENT_COLOR, fontWeight: 600 } : {}) }} title={t.andererAuftraggeber ? `${t.kunde} (anderer Auftraggeber)` : t.kunde}>{t.kunde}</td>
                                  <td className="mono ellipsis" style={ellipsisCell} title={t.auftragsNr}>{t.auftragsNr}</td>
                                  <td className="mono" style={{ whiteSpace: "nowrap" }}>{t.plz}</td>
                                  <td className="ellipsis" style={ellipsisCell} title={t.ort}>{t.ort}</td>
                                  <td className="mono" style={{ whiteSpace: "nowrap" }}>{t.ankunft}</td>
                                  <td className="mono" style={{ whiteSpace: "nowrap" }}>{t.abfahrt}</td>
                                  <td className="mono" style={{ textAlign: "right", whiteSpace: "nowrap" }}>{t.km ? Number(t.km).toLocaleString("de-DE") : "–"}</td>
                                  {COSTFIELDS.map((k) => (
                                    <td key={k} className="mono" style={{ textAlign: "right", whiteSpace: "nowrap" }}>{euro(t[k])}</td>
                                  ))}
                                  <td className="mono" style={{ textAlign: "right", whiteSpace: "nowrap", fontWeight: 700 }}>{euro(gesamt(t))}</td>
                                  <td style={{ whiteSpace: "nowrap" }}>
                                    <span style={{ color: sc.text, fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" }}>
                                      {t.status}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "import" && (
          <div style={{ maxWidth: 640 }}>
            <PageHeading icon={Upload} title="Import" />
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 24 }}>
              <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>Touren importieren</div>
              <div style={{ fontSize: 12.5, color: TEXT_MUTED, marginBottom: 16 }}>
                JSON-Datei auswählen (z. B. aus einer früheren Excel-Liste aufbereitet). Bereits
                vorhandene Touren (gleiches Datum + LKW + Auftrags-Nr.) werden automatisch übersprungen.
              </div>
              <input type="file" accept=".json" onChange={handleImportFile} />
              {importStatus && (
                <div style={{ marginTop: 14, fontSize: 13, color: MARINE, background: BG, borderRadius: 8, padding: "10px 14px" }}>
                  {importStatus}
                </div>
              )}
              {importPreview && (
                <div style={{ marginTop: 16 }}>
                  <div style={{ fontSize: 12.5, marginBottom: 10 }}>
                    Beispiel (erste Zeile): {formatDateDMY(importPreview[0]?.datum)} · {importPreview[0]?.lkw} ·{" "}
                    {importPreview[0]?.kunde || "(kein Kunde)"} · {euro(gesamt(importPreview[0] || {}))}
                  </div>
                  <button className="primary" onClick={confirmImport}>
                    <Upload size={15} /> {importPreview.length} Touren jetzt importieren
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "export" && (
          <div style={{ maxWidth: 760 }}>
            <PageHeading icon={FileDown} title="Export" subtitle="Wochen-Kontrolle als PDF oder Excel herunterladen" />

            <div style={{ display: "flex", alignItems: "flex-end", gap: 12, marginBottom: 8, flexWrap: "wrap" }}>
              <div>
                <label>Jahr</label>
                <input type="number" style={{ width: 100 }} value={epJahr} onChange={(e) => setEpJahr(Number(e.target.value))} />
              </div>
              <div>
                <label>Kalenderwoche</label>
                <input type="number" min="1" max="53" style={{ width: 100 }} value={epKw} onChange={(e) => setEpKw(Number(e.target.value))} />
              </div>
              <button className="ghost" title="Vorherige Woche" onClick={() => shiftWeek(-1)}>◀</button>
              <button className="ghost" title="Nächste Woche" onClick={() => shiftWeek(1)}>▶</button>
              <button className="ghost" onClick={() => { setEpJahr(isoWeekYear(today)); setEpKw(isoWeek(today)); }}>
                Aktuelle Woche
              </button>
            </div>

            <div style={{ fontSize: 12.5, color: TEXT_MUTED, marginBottom: 18 }}>
              KW {epKw}/{epJahr} ({formatDateShort(isoWeekMonday(epJahr, epKw))} – {formatDateShort(new Date(isoWeekMonday(epJahr, epKw).getTime() + 6 * 86400000))})
              &nbsp;· exportiert wird genau das, was auch in der Wochen-Kontrolle für diese Woche zu sehen ist.
            </div>

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18, marginBottom: 18 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Inhalt dieser Woche</div>
              {wochenBloecke.every((b) => b.touren.length === 0) && (
                <div style={{ fontSize: 12.5, color: TEXT_MUTED }}>Für diese Woche sind noch keine Touren erfasst.</div>
              )}
              {wochenBloecke.some((b) => b.touren.length > 0) && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {wochenBloecke.map((b) => (
                    <div key={b.plate} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12.5 }}>
                      <span style={{ width: 12, height: 12, borderRadius: 3, background: lkwBlockColor(b.plate), flexShrink: 0 }} />
                      <span className="mono" style={{ width: 90, fontWeight: 500 }}>{b.plate}</span>
                      <span style={{ color: TEXT_MUTED, flex: 1 }}>
                        {b.touren.length} {b.touren.length === 1 ? "Tour" : "Touren"}
                      </span>
                      <span className="mono" style={{ fontWeight: 600 }}>{euro(b.summe)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 280px", background: CARD, border: `1px solid ${BORDER}`, borderTop: `3px solid ${DANGER}`, borderRadius: 12, padding: 18 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                  <div style={{ width: 30, height: 30, borderRadius: 8, background: DANGER, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <FileText size={15} color="#fff" />
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: MARINE }}>PDF-Export</div>
                </div>
                <div style={{ fontSize: 11.5, color: TEXT_MUTED, marginBottom: 14 }}>
                  Druckfertiges Dokument, ein Abschnitt je LKW inkl. aller Touren und Summen.
                </div>
                <button className="primary" disabled={exportingPdf} onClick={handleExportPdf} style={exportingPdf ? { opacity: 0.6, cursor: "default" } : undefined}>
                  <FileDown size={15} /> {exportingPdf ? "Erstelle PDF …" : "Als PDF exportieren"}
                </button>
              </div>

              <div style={{ flex: "1 1 280px", background: CARD, border: `1px solid ${BORDER}`, borderTop: `3px solid ${SUCCESS}`, borderRadius: 12, padding: 18 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                  <div style={{ width: 30, height: 30, borderRadius: 8, background: SUCCESS, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <FileSpreadsheet size={15} color="#fff" />
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: MARINE }}>Excel-Export</div>
                </div>
                <div style={{ fontSize: 11.5, color: TEXT_MUTED, marginBottom: 14 }}>
                  Bearbeitbare .xlsx-Datei mit echten Zahlenwerten, ein Arbeitsblatt für die ganze Woche.
                </div>
                <button className="primary" disabled={exportingExcel} onClick={handleExportExcel} style={exportingExcel ? { opacity: 0.6, cursor: "default" } : undefined}>
                  <FileDown size={15} /> {exportingExcel ? "Erstelle Excel-Datei …" : "Als Excel exportieren"}
                </button>
              </div>
            </div>

            {exportError && (
              <div style={{ marginTop: 14, fontSize: 12.5, color: DANGER, background: DANGER_BG, borderRadius: 8, padding: "10px 14px" }}>
                {exportError}
              </div>
            )}
          </div>
        )}

        {tab === "ladestellen" && (
          <LadestellenSeite
            ladestellen={ladestellen}
            tours={tours}
            onChanged={async () => {
              const [l, t] = await Promise.all([db.fetchLadestellen(), db.fetchTours()]);
              setLadestellen(l);
              setTours(t);
            }}
          />
        )}

        {tab === "stamm" && (
          <div style={{ maxWidth: 560, display: "flex", flexDirection: "column", gap: 20 }}>
            <PageHeading icon={Users} title="Stammdaten" />
            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18 }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 14 }}>Fuhrpark</div>
              {fleet.map((f, i) => {
                const usedByTours = tours.filter((t) => t.lkw === f.plate).length;
                const confirming = confirmDeleteFleet === f.plate;
                return (
                  <div key={f.plate} style={{ padding: "8px 0", borderBottom: `1px solid ${BORDER}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="mono" style={{ fontSize: 13, fontWeight: 500, width: 110 }}>{f.plate}</span>
                      {f.note && (
                        <span style={{ background: WARN_BG, color: AMBER_DARK, fontSize: 10, fontWeight: 600, padding: "2px 7px", borderRadius: 20 }}>
                          {f.note}
                        </span>
                      )}
                      <span style={{ fontSize: 13, flex: 1 }}>{f.driver}</span>
                      {f.einsatzBis && f.einsatzBis < toLocalISODate(new Date()) && (
                        <span style={{ background: "#EDEFF2", color: TEXT_MUTED, fontSize: 10, fontWeight: 600, padding: "2px 7px", borderRadius: 20 }}>nicht mehr im Einsatz</span>
                      )}
                      <button className="ghost" style={{ padding: "4px 8px" }}
                        onClick={() => setConfirmDeleteFleet(confirming ? null : f.plate)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <div style={{ marginTop: 6, marginLeft: 118, display: "flex", gap: 10, flexWrap: "wrap", fontSize: 10.5, color: TEXT_MUTED }}
                      title="In welchem Zeitraum der LKW in Einsatzplan, Wochen-Kontrolle und Neue Tour erscheint (leer = immer). Miet-LKW nach Rückgabe nicht löschen, sondern 'bis' eintragen.">
                      <label style={{ margin: 0, display: "flex", alignItems: "center", gap: 4, fontSize: 10.5, color: TEXT_MUTED }}>
                        im Einsatz von
                        <input type="date" value={f.einsatzVon || ""} style={{ width: 128, padding: "2px 5px", fontSize: 11.5 }}
                          onChange={(e) => persistFleet(fleet.map((x) => (x.plate === f.plate ? { ...x, einsatzVon: e.target.value } : x)))} />
                      </label>
                      <label style={{ margin: 0, display: "flex", alignItems: "center", gap: 4, fontSize: 10.5, color: TEXT_MUTED }}>
                        bis
                        <input type="date" value={f.einsatzBis || ""} style={{ width: 128, padding: "2px 5px", fontSize: 11.5 }}
                          onChange={(e) => persistFleet(fleet.map((x) => (x.plate === f.plate ? { ...x, einsatzBis: e.target.value } : x)))} />
                      </label>
                    </div>
                    <div style={{ marginTop: 6, marginLeft: 118 }}>
                      {editingStartKm !== f.plate && (
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 11, color: TEXT_MUTED }}>
                            Start-KM:{" "}
                            <span className="mono" style={{ color: TEXT, fontWeight: 500 }}>
                              {f.startKm !== undefined && f.startKm !== "" ? Number(f.startKm).toLocaleString("de-DE") : "–"}
                            </span>
                            {f.startKmDatum ? ` (ab ${formatDateDMY(f.startKmDatum)})` : ""}
                          </span>
                          <button className="ghost" style={{ padding: "2px 6px" }} title="Start-KM bearbeiten" onClick={() => startEditKm(f)}>
                            <Pencil size={11} />
                          </button>
                          {f.startKmHistory && f.startKmHistory.length > 0 && (
                            <button className="ghost" style={{ padding: "2px 6px", fontSize: 10.5 }}
                              onClick={() => setExpandedKmHistory((h) => ({ ...h, [f.plate]: !h[f.plate] }))}>
                              Verlauf ({f.startKmHistory.length})
                            </button>
                          )}
                        </div>
                      )}

                      {editingStartKm === f.plate && !confirmingKmChange && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <input type="number" value={editKmValue} style={{ width: 100 }} onChange={(e) => setEditKmValue(e.target.value)} />
                          <span style={{ fontSize: 11, color: TEXT_MUTED }}>ab</span>
                          <input type="date" value={editKmDatum} style={{ width: 140 }} onChange={(e) => setEditKmDatum(e.target.value)} />
                          <button className="ghost" style={{ padding: "3px 8px", fontSize: 11.5 }} onClick={cancelEditKm}>Abbrechen</button>
                          <button className="primary" style={{ padding: "3px 10px", fontSize: 11.5 }} onClick={() => requestKmSave(f)}>Speichern</button>
                        </div>
                      )}

                      {editingStartKm === f.plate && confirmingKmChange && (
                        <div style={{ background: WARN_BG, borderRadius: 8, padding: "8px 10px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 11.5, color: AMBER_DARK, fontWeight: 500 }}>
                            Start-KM von {f.startKm !== undefined && f.startKm !== "" ? Number(f.startKm).toLocaleString("de-DE") : "–"}
                            {f.startKmDatum ? ` (ab ${formatDateDMY(f.startKmDatum)})` : ""} auf{" "}
                            {editKmValue !== "" ? Number(editKmValue).toLocaleString("de-DE") : "–"}
                            {editKmDatum ? ` (ab ${formatDateDMY(editKmDatum)})` : ""} ändern?
                          </span>
                          <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                            <button className="ghost" onClick={cancelEditKm}>Abbrechen</button>
                            <button className="primary" onClick={() => confirmKmSave(f)}>Bestätigen</button>
                          </div>
                        </div>
                      )}

                      {expandedKmHistory[f.plate] && f.startKmHistory && f.startKmHistory.length > 0 && (
                        <div style={{ marginTop: 6, fontSize: 10.5, color: TEXT_MUTED }}>
                          {f.startKmHistory.slice().reverse().map((h) => (
                            <div key={h.id}>
                              {formatDateDMY(h.changedAt)}: {h.from !== "" ? Number(h.from).toLocaleString("de-DE") : "–"}{h.fromDatum ? ` (ab ${formatDateDMY(h.fromDatum)})` : ""}
                              {" → "}
                              {h.to !== "" ? Number(h.to).toLocaleString("de-DE") : "–"}{h.toDatum ? ` (ab ${formatDateDMY(h.toDatum)})` : ""}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    {confirming && (
                      <div style={{ marginTop: 8, background: DANGER_BG, borderRadius: 8, padding: "10px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                        <span style={{ fontSize: 12.5, color: DANGER, fontWeight: 500 }}>
                          {f.plate} wirklich löschen?
                          {usedByTours > 0
                            ? ` Achtung: ${usedByTours} bestehende Tour${usedByTours === 1 ? "" : "en"} referenziert/referenzieren dieses Kennzeichen - diese Touren bleiben erhalten, zeigen das LKW-Feld aber weiter als Text an.`
                            : " Ist in keiner bisherigen Tour verwendet."}
                        </span>
                        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                          <button className="ghost" onClick={() => setConfirmDeleteFleet(null)}>Abbrechen</button>
                          <button className="primary" style={{ background: DANGER, color: "#fff" }}
                            onClick={() => { persistFleet(fleet.filter((x) => x.plate !== f.plate)); setConfirmDeleteFleet(null); }}>
                            Ja, löschen
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap", alignItems: "center" }}>
                <input placeholder="Kennzeichen" value={newPlate} onChange={(e) => setNewPlate(e.target.value)} style={{ flex: "1 1 120px" }} />
                <input placeholder="Standard-Fahrer (optional)" value={newDriver} onChange={(e) => setNewDriver(e.target.value)} style={{ flex: "1 1 140px" }} />
                <input placeholder="Start-KM" type="number" style={{ width: 100 }} value={newStartKm} onChange={(e) => setNewStartKm(e.target.value)} />
                <input type="date" title="Start-KM ab Datum" style={{ width: 140 }} value={newStartKmDatum} onChange={(e) => setNewStartKmDatum(e.target.value)} />
                <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11.5, color: TEXT_MUTED, marginBottom: 0, whiteSpace: "nowrap" }}>
                  <input type="checkbox" style={{ width: "auto" }} checked={newMiete} onChange={(e) => setNewMiete(e.target.checked)} />
                  Miet-LKW
                </label>
                <button className="primary" style={{ whiteSpace: "nowrap" }}
                  onClick={() => {
                    const plate = newPlate.trim();
                    if (!plate) return;
                    // Kennzeichen darf nicht doppelt angelegt werden - sonst würde
                    // fleet.find(...) an anderer Stelle (Einsatzplan, Start-KM, ...)
                    // immer nur den ersten Treffer finden und der zweite Eintrag
                    // wäre unerreichbar.
                    if (fleet.some((f) => f.plate.toLowerCase() === plate.toLowerCase())) {
                      setNewPlate("");
                      return;
                    }
                    persistFleet([...fleet, { plate, driver: newDriver, startKm: newStartKm, startKmDatum: newStartKmDatum, note: newMiete ? "Miet-LKW" : "", startKmHistory: [] }]);
                    setNewPlate(""); setNewDriver(""); setNewStartKm(""); setNewStartKmDatum(""); setNewMiete(false);
                  }}>
                  <PlusCircle size={14} />
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: TEXT_MUTED, marginTop: 8 }}>
                Start-KM ist der Kilometerstand, ab dem die Zählung im Einsatzplan losgeht (z. B. Jahresanfang). Der
                Standard-Fahrer ist nur ein Vorschlag - die tatsächliche Zuteilung pro Woche läuft über den Einsatzplan.
              </div>
            </div>

            <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 18 }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 14 }}>Fahrer</div>
              {drivers.length === 0 && (
                <div style={{ fontSize: 12, color: TEXT_MUTED, marginBottom: 8 }}>Noch keine Fahrer erfasst.</div>
              )}
              {drivers.map((d) => {
                const confirming = confirmDeleteDriver === d.id;
                return (
                  <div key={d.id} style={{ padding: "6px 0", borderBottom: `1px solid ${BORDER}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13, flex: 1, minWidth: 90, color: d.austritt && d.austritt < toLocalISODate(new Date()) ? TEXT_MUTED : undefined }}>
                        {d.name}
                        {d.austritt && d.austritt < toLocalISODate(new Date()) && <span style={{ fontSize: 10.5, marginLeft: 6, background: "#EDEFF2", padding: "1px 7px", borderRadius: 10 }}>ausgeschieden</span>}
                      </span>
                      <label style={{ margin: 0, fontSize: 10.5, color: TEXT_MUTED, display: "flex", alignItems: "center", gap: 4 }}
                        title="Ab wann der Fahrer in Einsatzplan und Neue Tour auswählbar ist (leer = immer)">
                        Eintritt
                        <input type="date" value={d.eintritt || ""} onChange={(e) => fahrerDatumAendern(d, { eintritt: e.target.value })} style={{ width: 128, padding: "2px 5px", fontSize: 11.5 }} />
                      </label>
                      <label style={{ margin: 0, fontSize: 10.5, color: TEXT_MUTED, display: "flex", alignItems: "center", gap: 4 }}
                        title="Bis wann der Fahrer auswählbar ist (leer = noch beschäftigt). Ausgeschiedene Fahrer nicht löschen, sondern Austritt eintragen.">
                        Austritt
                        <input type="date" value={d.austritt || ""} onChange={(e) => fahrerDatumAendern(d, { austritt: e.target.value })} style={{ width: 128, padding: "2px 5px", fontSize: 11.5 }} />
                      </label>
                      <button className="ghost" style={{ padding: "4px 8px" }}
                        onClick={() => setConfirmDeleteDriver(confirming ? null : d.id)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                    {confirming && (
                      <div style={{ marginTop: 8, background: DANGER_BG, borderRadius: 8, padding: "10px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                        <span style={{ fontSize: 12.5, color: DANGER, fontWeight: 500 }}>{d.name} wirklich löschen?</span>
                        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                          <button className="ghost" onClick={() => setConfirmDeleteDriver(null)}>Abbrechen</button>
                          <button className="primary" style={{ background: DANGER, color: "#fff" }}
                            onClick={() => { persistDrivers(drivers.filter((x) => x.id !== d.id)); setConfirmDeleteDriver(null); }}>
                            Ja, löschen
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                <input placeholder="Name" value={newDriverName} onChange={(e) => setNewDriverName(e.target.value)} />
                <button className="primary" style={{ whiteSpace: "nowrap" }} onClick={addDriver}>
                  <PlusCircle size={14} />
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: TEXT_MUTED, marginTop: 8 }}>
                Diese Liste ist die Grundlage für die Fahrer-Vorschläge in Einsatzplan, Neue Tour und den Dashboard-Filtern.
                Ausgeschiedene Fahrer bitte nicht löschen, sondern Austritt eintragen – dann bleiben sie für frühere Wochen auswählbar.
              </div>
            </div>
          </div>
        )}
      </div>
      </div>

      {dupWarning && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,42,67,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 }}>
          <div style={{ background: CARD, borderRadius: 12, padding: 24, width: 520 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
              <AlertTriangle size={18} color={AMBER_DARK} />
              <div style={{ fontSize: 15, fontWeight: 600 }}>Auftrags-Nr. existiert bereits</div>
            </div>
            <div style={{ fontSize: 12.5, color: TEXT_MUTED, marginBottom: 14 }}>
              "{form.auftragsNr}" ist schon {dupWarning.length === 1 ? "einmal" : `${dupWarning.length}-mal`} erfasst. Falls es wirklich dieselbe Tour ist, "Bearbeiten" wählen – ansonsten trotzdem als neue Tour speichern.
            </div>
            <div style={{ border: `1px solid ${BORDER}`, borderRadius: 8, overflow: "hidden", marginBottom: 18 }}>
              {dupWarning.map((t) => (
                <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", borderBottom: `1px solid ${BORDER}` }}>
                  <span className="mono" style={{ fontSize: 12.5, width: 90 }}>{formatDateDMY(t.datum)}</span>
                  <span className="mono" style={{ fontSize: 12.5, width: 80 }}>{t.lkw}</span>
                  <span style={{ fontSize: 12.5, flex: 1 }}>{t.kunde}</span>
                  <span style={{ fontSize: 11, fontWeight: 600, color: statusColors(t.status).text, background: statusColors(t.status).bg, padding: "2px 8px", borderRadius: 20 }}>{t.status}</span>
                  <button className="ghost" style={{ padding: "4px 8px" }} onClick={() => editFromWarning(t)}>
                    <Pencil size={12} /> Bearbeiten
                  </button>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <button className="ghost" onClick={() => setDupWarning(null)}>Abbrechen</button>
              <button className="primary" onClick={doSaveTour}>Trotzdem speichern</button>
            </div>
          </div>
        </div>
      )}

      {gsZuweisen && (
        <GutschriftZuweisen
          key={`${gsZuweisen.quelle}-${gsZuweisen.index ?? gsZuweisen.id}`}
          position={gsZuweisen.position}
          tours={tours}
          vorbelegt={gsZuweisen.vorbelegt}
          belegtIds={gsZuweisen.belegtIds}
          auchAbgerechnetStart={!!gsZuweisen.nacherfassung}
          onClose={() => setGsZuweisen(null)}
          onConfirm={confirmZuweisen}
        />
      )}

      {editId && editForm && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,42,67,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50 }}>
          <div style={{ background: CARD, borderRadius: 12, padding: 24, width: editGsVergleich ? 680 : 560, maxWidth: "calc(100vw - 24px)", maxHeight: "85vh", overflowY: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <div style={{ fontSize: 15, fontWeight: 600 }}>Tour bearbeiten</div>
              <button className="ghost" style={{ padding: 6 }} onClick={() => { setEditId(null); setEditForm(null); setEditFromGutschriftId(null); setEditGsVergleich(null); setGsAusbuchenOffen(false); setGsAusbuchenNotiz(""); setConfirmDelete(false); setEditErrors([]); setEditSaveNote(""); }}><X size={15} /></button>
            </div>
            {(editForm.gutschriftNr || (editGsHistory && editGsHistory.length > 0)) && (() => {
              const teil = editForm.status === "Teilabgerechnet";
              const liste = editGsHistory && editGsHistory.length > 0 ? editGsHistory : null;
              return (
                <div style={{ fontSize: 12.5, color: teil ? "#0B3D6B" : "#1B5E20", background: teil ? "#E7F1FB" : "#E7F6EF", borderRadius: 8, padding: "8px 12px", marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Receipt size={14} />
                    {liste ? (
                      <span style={{ fontWeight: 600 }}>Gutschrift-Buchungen (Status ergibt sich daraus)</span>
                    ) : (
                      <span>
                        Abgerechnet über Gutschrift-Nr. <span className="mono" style={{ fontWeight: 700 }}>{editForm.gutschriftNr}</span>
                        {editForm.gutschriftDatum ? ` vom ${formatDateDMY(editForm.gutschriftDatum)}` : ""}
                      </span>
                    )}
                  </div>
                  {liste && (
                    <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
                      {liste.map((g) => (
                        <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span className="mono" style={{ minWidth: 80, textAlign: "right", fontWeight: 700 }}>{euro(g.betrag)}</span>
                          <span>
                            {g.art === "ausbuchung" ? "Differenz ausgebucht" : g.art === "altbestand" ? "Altbestand" : g.art === "rechnung" ? "Rechnung" : g.teil ? "Teilgutschrift" : "Gutschrift"}
                            {g.gutschrift_nr ? <> <span className="mono" style={{ fontWeight: 700 }}>{g.gutschrift_nr}</span></> : ""}
                            {g.gutschrift_datum ? ` vom ${formatDateDMY(g.gutschrift_datum)}` : ""}
                            {g.notiz ? <span style={{ color: TEXT_MUTED }}> · {g.notiz}</span> : ""}
                          </span>
                          <button type="button" className="ghost" style={{ padding: "1px 7px", fontSize: 11, marginLeft: "auto" }}
                            title="Buchung zurücknehmen" onClick={() => gsBuchungRueckgaengig(g)}>
                            <Undo2 size={11} /> Zurücknehmen
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {teil && (
                    <div style={{ marginTop: 6, fontWeight: 600 }}>
                      Noch offen: {euro(offenBetrag(editForm))}{formatFelder(editForm.offenFelder) ? ` (${formatFelder(editForm.offenFelder)})` : ""}
                    </div>
                  )}
                </div>
              );
            })()}
            {editGsVergleich && (() => {
              // Vergleich je Kostenart: aktuelle Werte im Formular (live) gegen die
              // Zeilen der Gutschrift-Position.
              const gsF = felderAusZeilen(editGsVergleich.zeilen);
              // Bereits teilabgerechnete Tour: nur der offene Rest wird verglichen.
              const gebucht = editForm.status === "Teilabgerechnet";
              const tourF = gebucht ? offenFelder(editForm) : null;
              const felder = [...COSTFIELDS, "sonstige"].filter((k) => r2(tourF ? tourF[k] : editForm[k]) || r2(gsF[k]));
              const rows = felder.map((k) => {
                const tour = tourF ? r2(tourF[k]) : k === "sonstige" ? 0 : r2(editForm[k]);
                const gs = r2(gsF[k]);
                return { k, tour, gs, diff: r2(gs - tour) };
              });
              const sumTour = r2(offenBetrag(editForm));
              const sumGs = r2(editGsVergleich.betrag);
              const passt = Math.abs(sumGs - sumTour) <= 0.01;
              return (
                <div style={{ border: `1px solid ${passt ? "#BFE5D3" : "#F3C7A8"}`, borderRadius: 10, padding: "10px 12px", marginBottom: 14, background: passt ? "#F3FBF7" : "#FFF7F1" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8, color: passt ? SUCCESS : "#7A2E00" }}>
                    {passt ? "✓ Summe passt jetzt zur Gutschrift" : `Abweichung zur Gutschrift: ${euro(r2(sumGs - sumTour))}`}
                    <span style={{ fontWeight: 400, color: TEXT_MUTED }}> · Pos. {editGsVergleich.orderNr}{editGsVergleich.belegNr ? ` · GS ${editGsVergleich.belegNr}` : ""}</span>
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table style={{ fontSize: 12 }}>
                      <thead>
                        <tr>
                          <th></th>
                          {rows.map((r) => <th key={r.k} style={{ textAlign: "right" }}>{FELD_LABEL[r.k]}</th>)}
                          <th style={{ textAlign: "right" }}>Summe</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td style={{ fontWeight: 600 }}>{gebucht ? "Tour offen" : "Tour"}</td>
                          {rows.map((r) => <td key={r.k} className="mono" style={{ textAlign: "right" }}>{euro(r.tour)}</td>)}
                          <td className="mono" style={{ textAlign: "right", fontWeight: 700 }}>{euro(sumTour)}</td>
                        </tr>
                        <tr>
                          <td style={{ fontWeight: 600 }}>Gutschrift</td>
                          {rows.map((r) => <td key={r.k} className="mono" style={{ textAlign: "right" }}>{euro(r.gs)}</td>)}
                          <td className="mono" style={{ textAlign: "right", fontWeight: 700 }}>{euro(sumGs)}</td>
                        </tr>
                        <tr>
                          <td style={{ fontWeight: 600 }}>Differenz</td>
                          {rows.map((r) => (
                            <td key={r.k} className="mono" style={{ textAlign: "right", fontWeight: Math.abs(r.diff) > 0.01 ? 700 : 400, color: Math.abs(r.diff) > 0.01 ? DANGER : SUCCESS }}>
                              {Math.abs(r.diff) > 0.01 ? (
                                <>
                                  {r.diff > 0 ? "+" : ""}{euro(r.diff)}
                                  {r.k !== "sonstige" && !gebucht && (
                                    <div>
                                      <button type="button" className="ghost" style={{ padding: "1px 6px", fontSize: 10.5, marginTop: 2 }}
                                        title="Betrag aus der Gutschrift in die Tour übernehmen"
                                        onClick={() => setEditForm({ ...editForm, [r.k]: String(r.gs) })}>
                                        übernehmen
                                      </button>
                                    </div>
                                  )}
                                </>
                              ) : "✓"}
                            </td>
                          ))}
                          <td className="mono" style={{ textAlign: "right", fontWeight: 700, color: passt ? SUCCESS : DANGER }}>{passt ? "✓" : euro(r2(sumGs - sumTour))}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  {Array.isArray(editGsVergleich.zeilen) && editGsVergleich.zeilen.length > 0 && (
                    <div style={{ fontSize: 11, color: TEXT_MUTED, marginTop: 6 }}>
                      Zeilen laut Gutschrift: {editGsVergleich.zeilen.map((z, i) => <span key={i}>{i > 0 ? " · " : ""}{z.label} {euro(z.betrag)}</span>)}
                    </div>
                  )}
                  {editGsVergleich.positionId && (
                    <div style={{ fontSize: 11.5, color: TEXT_MUTED, marginTop: 6 }}>
                      Abschluss über die Knöpfe unten: abrechnen, als Teilgutschrift buchen oder Differenz ausbuchen.
                      "Nur speichern" lässt die Position in der Prüfliste.
                    </div>
                  )}
                </div>
              );
            })()}
            {tourGesperrt(editForm) && (
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#1B5E20", background: "#E7F6EF", border: "1px solid #BFE5D3", borderRadius: 8, padding: "8px 12px", marginBottom: 14, fontWeight: 600 }}>
                🔒 Vollständig abgerechnet - Tour ist gesperrt und kann nicht geändert oder gelöscht werden.
              </div>
            )}
            <fieldset disabled={tourGesperrt(editForm)} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, fontSize: 13, color: TEXT, cursor: "pointer" }}>
              <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={!!editForm.andererAuftraggeber}
                onChange={(e) => {
                  setEditForm(toggleAnderer(editForm, e.target.checked));
                  if (e.target.checked) setEditErrors(editErrors.filter((k) => !ANDERER_NICHT_PFLICHT.includes(k)));
                }} />
              <span style={{ fontWeight: 500 }}>Anderer Auftraggeber</span>
              <span style={{ fontSize: 11.5, color: TEXT_MUTED }}>· nur Fracht erfassen</span>
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div><label>Datum *</label>
                <input type="date" value={editForm.datum} style={fieldStyle("datum", editErrors)}
                  onChange={(e) => {
                    const datum = e.target.value;
                    const diesel = calcDiesel(editForm.km, datum);
                    setEditForm({ ...editForm, datum, ...(diesel !== "" ? { diesel } : {}) });
                    setEditErrors(editErrors.filter((k) => k !== "datum"));
                  }} />
              </div>
              <div><label>LKW *</label>
                <select value={editForm.lkw} style={fieldStyle("lkw", editErrors)}
                  onChange={(e) => { handlePlateChange(e.target.value, setEditForm, editForm, false); setEditErrors(editErrors.filter((k) => k !== "lkw")); }}>
                  <option value="">Auswählen …</option>
                  {fleetImZeitraum(editForm.datum, editForm.datum, editForm.lkw).map((f) => <option key={f.plate} value={f.plate}>{f.plate}</option>)}
                </select>
              </div>
              <div><label>Fahrer *</label>
                <select value={editForm.fahrer} style={fieldStyle("fahrer", editErrors)}
                  onChange={(e) => { setEditForm({ ...editForm, fahrer: e.target.value }); setEditErrors(editErrors.filter((k) => k !== "fahrer")); }}>
                  <option value="">Bitte wählen …</option>
                  {fahrerOptionenFuer(editForm.datum, editForm.datum, editForm.fahrer).map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </div>
              <div><label>Auftrags-Nr. *</label>
                <input value={editForm.auftragsNr} style={fieldStyle("auftragsNr", editErrors)}
                  onChange={(e) => { setEditForm({ ...editForm, auftragsNr: e.target.value }); setEditErrors(editErrors.filter((k) => k !== "auftragsNr")); }} />
              </div>
              <div><label>Container-Nr.{!editForm.andererAuftraggeber && " *"}</label>
                <input value={editForm.containerNr} disabled={editForm.andererAuftraggeber} style={{ ...fieldStyle("containerNr", editErrors), ...lockStyle(editForm.andererAuftraggeber) }}
                  onChange={(e) => { setEditForm({ ...editForm, containerNr: e.target.value.toUpperCase() }); setEditErrors(editErrors.filter((k) => k !== "containerNr")); }}
                  onBlur={() => setEditForm({ ...editForm, containerNr: normalizeContainerNr(editForm.containerNr) })} />
              </div>
              <div><label>Kunde *</label>
                <CustomerAutocomplete
                  customers={customerOptions}
                  value={editForm.kunde}
                  style={fieldStyle("kunde", editErrors)}
                  onChange={(v) => { setEditForm({ ...editForm, kunde: v }); setEditErrors(editErrors.filter((k) => k !== "kunde")); }}
                  onSelect={(c) => {
                    setEditForm({
                      ...editForm, kunde: c.name,
                      plz: c.plz || editForm.plz, ort: c.ort || editForm.ort,
                      ...(!editForm.andererAuftraggeber && c.defaultMaut !== "" && c.defaultMaut !== null ? { maut: c.defaultMaut } : {}),
                    });
                    setEditErrors(editErrors.filter((k) => !["kunde", "plz", "ort"].includes(k)));
                  }}
                />
              </div>
              <div><label>PLZ *</label>
                <input value={editForm.plz} style={fieldStyle("plz", editErrors)}
                  onChange={(e) => { setEditForm({ ...editForm, plz: e.target.value }); setEditErrors(editErrors.filter((k) => k !== "plz")); }} />
              </div>
              <div><label>Ort *</label>
                <input value={editForm.ort} style={fieldStyle("ort", editErrors)}
                  onChange={(e) => { setEditForm({ ...editForm, ort: e.target.value }); setEditErrors(editErrors.filter((k) => k !== "ort")); }} />
              </div>
              <div><label>Ankunft{!editForm.andererAuftraggeber && " *"}</label>
                <input type="time" value={editForm.ankunft} disabled={editForm.andererAuftraggeber} style={{ ...fieldStyle("ankunft", editErrors), ...lockStyle(editForm.andererAuftraggeber) }}
                  onChange={(e) => { setEditForm({ ...editForm, ankunft: e.target.value }); setEditErrors(editErrors.filter((k) => k !== "ankunft")); }} />
              </div>
              <div><label>Abfahrt{!editForm.andererAuftraggeber && " *"}</label>
                <input type="time" value={editForm.abfahrt} disabled={editForm.andererAuftraggeber} style={{ ...fieldStyle("abfahrt", editErrors), ...lockStyle(editForm.andererAuftraggeber) }}
                  onChange={(e) => { setEditForm({ ...editForm, abfahrt: e.target.value }); setEditErrors(editErrors.filter((k) => k !== "abfahrt")); }} />
              </div>
              <div><label>Abrechnungs-KM{!editForm.andererAuftraggeber && " *"}</label>
                <input type="number" value={editForm.km} disabled={editForm.andererAuftraggeber} style={{ ...fieldStyle("km", editErrors), ...lockStyle(editForm.andererAuftraggeber) }}
                  onChange={(e) => {
                    const km = e.target.value;
                    const fracht = calcFracht(km);
                    const diesel = calcDiesel(km, editForm.datum);
                    setEditForm({ ...editForm, km, ...(fracht !== "" ? { fracht } : {}), ...(diesel !== "" ? { diesel } : {}) });
                    setEditErrors(editErrors.filter((k) => k !== "km"));
                  }} />
              </div>
              {COSTFIELDS.map((k) => {
                const locked = editForm.andererAuftraggeber && ANDERER_GESPERRT.includes(k);
                return (
                <div key={k}>
                  <label>
                    {COSTFIELD_LABELS[k]}
                    {(k === "fracht" || k === "diesel") && !editForm.andererAuftraggeber && <span style={{ color: TEXT_MUTED }}> · automatisch berechnet</span>}
                  </label>
                  <input type="number" value={editForm[k]} disabled={locked}
                    style={(() => {
                      const base = lockStyle(locked);
                      if (!editGsVergleich || editForm.status === "Teilabgerechnet") return base;
                      const gs = r2(felderAusZeilen(editGsVergleich.zeilen)[k]);
                      if (Math.abs(gs - r2(editForm[k])) <= 0.01) return base;
                      return { ...(base || {}), borderColor: DANGER, background: "#FFF3EE" };
                    })()}
                    onChange={(e) => setEditForm({ ...editForm, [k]: e.target.value })} />
                  {editGsVergleich && editForm.status !== "Teilabgerechnet" && Math.abs(r2(felderAusZeilen(editGsVergleich.zeilen)[k]) - r2(editForm[k])) > 0.01 && (
                    <div style={{ fontSize: 10.5, color: DANGER, marginTop: 2 }}>Gutschrift: {euro(felderAusZeilen(editGsVergleich.zeilen)[k] || 0)}</div>
                  )}
                </div>
                );
              })}
              <div style={{ gridColumn: "1 / -1" }}><label>Bemerkungen</label><textarea rows={2} value={editForm.bemerkungen} onChange={(e) => setEditForm({ ...editForm, bemerkungen: e.target.value })} /></div>
              <div style={{ gridColumn: "1 / -1" }}>
                <label>Status *</label>
                {(() => {
                  // Touren mit Gutschrift-Buchungen: Status ergibt sich daraus und ist
                  // hier gesperrt (Änderung nur über "Zurücknehmen" der Buchung).
                  const gebucht = (editGsHistory && editGsHistory.length > 0) || editForm.betragGutgeschrieben != null;
                  return (
                    <>
                      <select value={editForm.status} disabled={gebucht}
                        style={{ ...(statusFieldStyle(editForm.status, editErrors) || {}), ...(gebucht ? { cursor: "not-allowed", opacity: 0.85 } : {}) }}
                        onChange={(e) => { setEditForm({ ...editForm, status: e.target.value }); setEditErrors(editErrors.filter((k) => k !== "status")); }}>
                        <option value="">Bitte wählen …</option>
                        <option>Offen</option><option>Reklamiert</option>
                        {gebucht && <option>Teilabgerechnet</option>}
                        <option>Abgerechnet</option>
                      </select>
                      {gebucht && (
                        <div style={{ fontSize: 11, color: TEXT_MUTED, marginTop: 3 }}>
                          Ergibt sich aus den Gutschrift-Buchungen oben - ändern über "Zurücknehmen".
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
            </fieldset>
            <div style={{ marginTop: 18, background: BG, borderRadius: 8, padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 13, fontWeight: 500, color: TEXT_MUTED }}>Gesamtsumme</span>
              <span className="mono" style={{ fontSize: 18, fontWeight: 600, color: MARINE }}>{euro(gesamt(editForm))}</span>
            </div>
            <div style={{ fontSize: 11, color: TEXT_MUTED, marginTop: 10 }}>* Pflichtfeld</div>
            {confirmDelete && (
              <div style={{ marginTop: 16, background: DANGER_BG, borderRadius: 8, padding: "12px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <span style={{ fontSize: 13, color: DANGER, fontWeight: 500 }}>
                  Tour wirklich löschen? Das lässt sich nicht rückgängig machen.
                </span>
                <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                  <button className="ghost" onClick={() => setConfirmDelete(false)}>Abbrechen</button>
                  <button className="primary" style={{ background: DANGER, color: "#fff" }} onClick={() => deleteTour(editId)}>
                    Ja, löschen
                  </button>
                </div>
              </div>
            )}
            {editSaveNote && (
              <div style={{ marginTop: 12, fontSize: 12.5, color: DANGER }}>{editSaveNote}</div>
            )}
            <div style={{ marginTop: 16, display: "flex", justifyContent: "space-between" }}>
              {tourGesperrt(editForm) ? <span /> : (
                <button className="ghost" style={{ color: DANGER, borderColor: DANGER_BG }} onClick={() => setConfirmDelete(true)}><Trash2 size={14} /> Löschen</button>
              )}
              {tourGesperrt(editForm) ? (
                <button className="ghost" onClick={() => { setEditId(null); setEditForm(null); setEditFromGutschriftId(null); setEditGsVergleich(null); setEditErrors([]); setEditSaveNote(""); }}>Schließen</button>
              ) : editGsVergleich?.positionId ? (() => {
                const rest = r2(offenBetrag(editForm) - r2(editGsVergleich.betrag)); // > 0: GS zahlt weniger
                const passt = Math.abs(rest) <= 0.01;
                const dis = gsBusy ? { opacity: 0.6, cursor: "default" } : undefined;
                return (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <button className="ghost" disabled={gsBusy} onClick={saveEdit} title="Tour speichern, Position bleibt in der Prüfliste">
                      <Save size={14} /> Nur speichern
                    </button>
                    {rest > 0.01 && (
                      <>
                        <button className="ghost" disabled={gsBusy} style={dis} onClick={() => setGsAusbuchenOffen(!gsAusbuchenOffen)}
                          title="Gutschrift buchen und die Differenz bewusst nicht weiter verfolgen">
                          Differenz ausbuchen …
                        </button>
                        <button className="primary" disabled={gsBusy} style={{ ...(dis || {}), background: "#0B3D6B", color: "#fff" }} onClick={() => gsAbschliessen("teil")}
                          title={`${euro(editGsVergleich.betrag)} buchen, offen bleiben ${euro(rest)}`}>
                          <CheckCircle2 size={14} /> Als Teilgutschrift buchen (offen {euro(rest)})
                        </button>
                      </>
                    )}
                    {rest <= 0.01 && (
                      <button className="primary" disabled={gsBusy} style={dis} onClick={() => gsAbschliessen("abrechnen")}>
                        <CheckCircle2 size={14} /> {passt ? "Speichern & abrechnen" : `Abrechnen (Gutschrift zahlt ${euro(-rest)} mehr)`}
                      </button>
                    )}
                  </div>
                );
              })() : (
                <button className="primary" onClick={saveEdit}><Save size={14} /> Speichern</button>
              )}
            </div>
            {editGsVergleich?.positionId && gsAusbuchenOffen && (
              <div style={{ marginTop: 10, border: `1px solid ${BORDER}`, borderRadius: 8, padding: "10px 12px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontSize: 12.5 }}>
                  Differenz {euro(r2(offenBetrag(editForm) - r2(editGsVergleich.betrag)))} ausbuchen - Grund:
                </span>
                <input value={gsAusbuchenNotiz} onChange={(e) => setGsAusbuchenNotiz(e.target.value)}
                  placeholder="z. B. Maut-Rundung akzeptiert, mit Contargo geklärt" style={{ flex: "1 1 240px" }} />
                <button className="primary" disabled={gsBusy || !gsAusbuchenNotiz.trim()}
                  style={gsBusy || !gsAusbuchenNotiz.trim() ? { opacity: 0.6, cursor: "default" } : undefined}
                  onClick={() => gsAbschliessen("ausbuchen")}>
                  Buchen & ausbuchen
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
// Neuaufbau Ladestellen-Dubletten
