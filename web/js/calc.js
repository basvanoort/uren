// Rekenregels voor uren, saldo en facturabel. Geen DOM, geen opslag: alleen pure functies.
// Datums zijn strings 'JJJJ-MM-DD' in lokale tijd; tijden zijn ISO-strings.

const HELE_DAG_TYPES = ['verlof', 'ziek', 'feestdag'];

export const pad = (n) => String(n).padStart(2, '0');

export function datumVan(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export const vandaag = (nu = new Date()) => datumVan(nu);

// Rekent in UTC zodat zomer- en wintertijd geen dag kunnen verschuiven.
export function plusDagen(datum, n) {
  const d = new Date(`${datum}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// 0 = maandag ... 6 = zondag
export function weekdag(datum) {
  return (new Date(`${datum}T12:00:00Z`).getUTCDay() + 6) % 7;
}
export const maandag = (datum) => plusDagen(datum, -weekdag(datum));

export function fmt(min) {
  const m = Math.round(Math.abs(min));
  return `${min < 0 ? '−' : ''}${Math.floor(m / 60)}:${pad(m % 60)}`;
}
export const fmtSaldo = (min) => (min > 0 ? '+' : '') + fmt(min);

// Uren als decimaal getal met komma, zoals in Auster: 6:15 -> "6,25", 8:10 -> "8,17".
export function fmtDec(min) {
  const t = (Math.abs(min) / 60).toFixed(2).replace('.', ',');
  return `${min < 0 && t !== '0,00' ? '−' : ''}${t}`;
}
export const fmtDecSaldo = (min) => (Math.round(min / 0.6) > 0 ? '+' : '') + fmtDec(min);

// "1:30", "1,5", "1.5" of "90m" -> minuten; null als het geen geldige invoer is.
export function parseDuur(tekst) {
  const t = String(tekst ?? '').trim().replace(',', '.');
  if (!t) return null;
  let m;
  if ((m = t.match(/^(\d+):(\d{1,2})$/))) return +m[1] * 60 + +m[2];
  if ((m = t.match(/^(\d+)\s*m$/i))) return +m[1];
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t) * 60);
  return null;
}

export function normMin(datum, contracten) {
  const c = contracten.find(
    (p) => p.geldig_vanaf <= datum && (!p.geldig_tot || datum <= p.geldig_tot));
  return c ? c.norm_min[weekdag(datum)] : 0;
}

// Netto minuten die een registratie meetelt voor het saldo.
// - compensatie telt 0: het saldo daalt vanzelf doordat de norm niet gehaald wordt
// - verlof/ziek/feestdag zonder tijden tellen als de norm van die dag (neutraal)
// - een lopende klok telt tot 'nu'
export function nettoMin(entry, contracten, nu = new Date()) {
  if (entry.type === 'compensatie') return 0;
  if (entry.start) {
    const eind = entry.eind ? new Date(entry.eind) : nu;
    const bruto = (eind - new Date(entry.start)) / 60000;
    return Math.max(0, Math.round(bruto) - (entry.pauze_min || 0));
  }
  if (entry.duur_min != null) return entry.duur_min;
  if (HELE_DAG_TYPES.includes(entry.type)) return normMin(entry.datum, contracten);
  return 0;
}

// Minuten van één verdelingsrij, gegeven de netto minuten van de registratie.
export function rijMin(rij, netto) {
  const aandeel = rij.aandeel_min ?? Math.round((netto * (rij.aandeel_pct ?? 0)) / 100);
  const facturabel = Math.min(aandeel,
    rij.facturabel_min ?? Math.round((aandeel * (rij.facturabel_pct ?? 0)) / 100));
  return { aandeel, facturabel };
}

// Nog niet aan een project toegewezen minuten van een werkregistratie.
export function openMin(entry, rijen, contracten, nu) {
  if (entry.type !== 'werk') return 0;
  const netto = nettoMin(entry, contracten, nu);
  const toegewezen = rijen.reduce((s, r) => s + rijMin(r, netto).aandeel, 0);
  return Math.max(0, netto - toegewezen);
}

// Gewerkt, norm en verschil over een periode (beide datums inclusief).
export function saldo(entries, contracten, van, tot, nu = new Date()) {
  const perDag = new Map();
  for (const e of entries) {
    if (e.datum < van || e.datum > tot) continue;
    perDag.set(e.datum, (perDag.get(e.datum) || 0) + nettoMin(e, contracten, nu));
  }
  let gewerkt = 0, norm = 0;
  for (let d = van; d <= tot; d = plusDagen(d, 1)) {
    gewerkt += perDag.get(d) || 0;
    norm += normMin(d, contracten);
  }
  return { gewerkt, norm, verschil: gewerkt - norm };
}

// Tijd-voor-tijd-saldo: vanaf de start van het eerste contract t/m 'tot'.
export function tvtSaldo(entries, contracten, tot, nu) {
  if (!contracten.length) return 0;
  const van = contracten.map((c) => c.geldig_vanaf).sort()[0];
  return van > tot ? 0 : saldo(entries, contracten, van, tot, nu).verschil;
}

// Moet de app vragen of je nog aan het werk bent? Ja als de klok loopt, het meest recente
// moment 'grens' (standaard 17:30) na de start ligt, en je sinds die grens nog niet "Ja" hebt gezegd.
// Zo komt de vraag ook bij een klok die sinds gisteren doorloopt, en na "Ja" pas de volgende dag weer.
export function laatsteGrens(nu = new Date(), grens = '17:30') {
  const vandaag = new Date(`${datumVan(nu)}T${grens}:00`);
  return nu >= vandaag ? vandaag : new Date(`${plusDagen(datumVan(nu), -1)}T${grens}:00`);
}

export function moetVragen(entry, nu = new Date(), grens = '17:30') {
  if (!entry || !entry.start || entry.eind) return false;
  const g = laatsteGrens(nu, grens);
  if (new Date(entry.start) >= g) return false;
  return !(entry.bevestigd_op && new Date(entry.bevestigd_op) >= g);
}

// Ochtendvraag "Ben je al aan het werk en vergeten in te checken?": op een dag met normuren,
// tussen 'van' (08:30) en 12:00, als er vandaag nog niets geregistreerd is, er geen klok loopt
// en je vandaag nog geen "Nee" hebt gezegd.
export function moetOchtendVragen({ nu = new Date(), entries = [], contracten = [], beantwoord = null, van = '08:30', tot = '12:00' }) {
  const dag = datumVan(nu);
  const hhmm = `${pad(nu.getHours())}:${pad(nu.getMinutes())}`;
  if (hhmm < van || hhmm >= tot) return false;
  if (beantwoord === dag) return false;
  if (normMin(dag, contracten) <= 0) return false;
  return !entries.some((e) => e.datum === dag || (e.start && !e.eind));
}

// Afronden van in- en uitkloktijden naar het dichtstbijzijnde veelvoud van 'stap' minuten
// (8:53 -> 9:00 bij 15). Naar het dichtstbijzijnde, zodat het voor beide kanten eerlijk uitpakt.
// Nederland heeft een tijdverschil in hele uren, dus afronden op de klok in UTC is hetzelfde
// als afronden op de Nederlandse klok. stap <= 1: alleen de seconden eraf.
export function afronden(moment, stap = 15) {
  const ms = Math.max(1, stap) * 60000;
  return new Date(Math.round(moment.getTime() / ms) * ms);
}
