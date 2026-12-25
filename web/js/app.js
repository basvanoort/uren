import * as C from './calc.js';
import { maakStore } from './store.js';
import { PCLOUD_CLIENT_ID } from './config.js';
import { VERSIE } from './versie.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => crypto.randomUUID();

const TYPES = { werk: 'Werk', verlof: 'Verlof', ziek: 'Ziek', feestdag: 'Feestdag', compensatie: 'Tijd-voor-tijd opgenomen' };
// De waarde 'kantoor' is Bergeijk (zo bleven bestaande registraties kloppen toen Krefeld erbij kwam).
const LOCATIES = { '': '—', kantoor: 'Kantoor Bergeijk', kantoor_krefeld: 'Kantoor Krefeld', thuis: 'Thuis', onderweg: 'Onderweg' };
const DAGEN = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];

let store, sessie;
let S = { klanten: [], projecten: [], entries: [], verdeling: [], contract_perioden: [], api_tokens: [] };
let tab = 'vandaag';
let week = C.maandag(C.vandaag());
let maand = C.vandaag().slice(0, 7);
let dlg = null;
let spraak = { bezig: false, melding: '' }; // toestand van het spraakveld
let nieuwToken = ''; // net aangemaakt Siri-token, één keer zichtbaar
let backup = null; // status van de pCloud-back-up: null = nog niet opgehaald
let push = { abo: null, melding: '', fout: false }; // push-abonnement van dit apparaat
let diag = { laatstePush: null, badge: 'nog niet geprobeerd' }; // controle van meldingen op dit apparaat

// ---------- data ----------

function toon(tekst) {
  const el = $('#melding');
  el.textContent = tekst;
  el.classList.add('toon');
  setTimeout(() => el.classList.remove('toon'), 6000);
}

function meld(fout) {
  const el = $('#melding');
  el.textContent = `Opslaan mislukt: ${fout.message || fout}`;
  el.classList.add('toon');
  setTimeout(() => el.classList.remove('toon'), 6000);
}

// Past eerst het geheugen aan (scherm reageert direct) en schrijft dan weg.
// Mislukt het wegschrijven, dan wordt de echte stand opnieuw geladen.
async function bewaar(tabel, rij) {
  const i = S[tabel].findIndex((r) => r.id === rij.id);
  if (i < 0) S[tabel].push(rij); else S[tabel][i] = rij;
  try { await store.bewaar(tabel, rij); } catch (e) { meld(e); S = await store.laad(); }
}
// Wijzigt alleen de opgegeven velden van een lopende klok. Was die intussen al gestopt
// (bijv. op een ander apparaat), dan gebeurt er niets en wordt de actuele stand opgehaald.
async function wijzigLopend(id, velden) {
  let gelukt = false;
  try { gelukt = await store.wijzigLopend(id, velden); } catch (e) { meld(e); }
  if (gelukt) {
    const rij = S.entries.find((r) => r.id === id);
    if (rij) Object.assign(rij, velden);
  } else {
    try { S = await store.laad(); } catch { /* geen verbinding */ }
    toon('Deze klok was intussen al gestopt. De actuele stand is opgehaald.');
  }
  return gelukt;
}

async function verwijder(tabel, id) {
  S[tabel] = S[tabel].filter((r) => r.id !== id);
  if (tabel === 'entries') S.verdeling = S.verdeling.filter((r) => r.entry_id !== id);
  try { await store.verwijder(tabel, id); } catch (e) { meld(e); S = await store.laad(); }
}

const project = (id) => S.projecten.find((p) => p.id === id);
const klant = (id) => S.klanten.find((k) => k.id === id);
const projNaam = (id) => { const p = project(id); return p ? `${klant(p.klant_id)?.naam ?? '?'} · ${p.naam}` : '?'; };
const rijenVan = (entryId) => S.verdeling.filter((r) => r.entry_id === entryId);
const netto = (e) => C.nettoMin(e, S.contract_perioden);
const lopend = () => S.entries.find((e) => e.start && !e.eind);
const uur = (iso) => { const d = new Date(iso); return `${C.pad(d.getHours())}:${C.pad(d.getMinutes())}`; };
const isoVan = (datum, hhmm) => new Date(`${datum}T${hhmm}:00`).toISOString();
// Tijdstip voor in- en uitklokken, afgerond volgens Beheer → Afronding (standaard 15 minuten).
const nuMinuut = () => C.afronden(new Date(), S.instellingen[0]?.afronding_min ?? 15);
const dagLabel = (datum, opties = { weekday: 'short', day: 'numeric', month: 'short' }) =>
  new Date(`${datum}T12:00:00`).toLocaleDateString('nl-NL', opties);
const kleur = (min) => (min > 0 ? 'plus' : min < 0 ? 'min' : '');
const opDatum = (datum) => S.entries.filter((e) => e.datum === datum)
  .sort((a, b) => (a.start || '').localeCompare(b.start || ''));

function standaarddag() {
  try { return { start: '08:30', eind: '17:00', pauze: 30, ...JSON.parse(localStorage.getItem('uren-standaarddag')) }; }
  catch { return { start: '08:30', eind: '17:00', pauze: 30 }; }
}

// Actieve projecten, meest recent gebruikte eerst.
function recenteProjecten() {
  const laatst = new Map();
  for (const r of S.verdeling) {
    const e = S.entries.find((x) => x.id === r.entry_id);
    const wanneer = e ? (e.start || e.datum) : '';
    if (wanneer > (laatst.get(r.project_id) || '')) laatst.set(r.project_id, wanneer);
  }
  return S.projecten.filter((p) => p.actief)
    .sort((a, b) => (laatst.get(b.id) || '').localeCompare(laatst.get(a.id) || ''));
}

// ---------- klokken ----------

async function start(projectId, vanaf) {
  const nu = vanaf ? new Date(vanaf) : nuMinuut();
  const e = {
    id: uid(), datum: C.datumVan(nu), type: 'werk', start: nu.toISOString(), eind: null,
    duur_min: null, pauze_min: 0, locatie: null, notitie: '', bron: 'app',
  };
  await bewaar('entries', e);
  if (projectId) await koppel(e.id, projectId);
}
async function koppel(entryId, projectId) {
  await bewaar('verdeling', {
    id: uid(), entry_id: entryId, project_id: projectId, aandeel_pct: 100, aandeel_min: null,
    facturabel_pct: project(projectId)?.standaard_facturabel_pct ?? 100, facturabel_min: null,
  });
}
async function stop() {
  const e = lopend();
  // Na afronden nooit vóór de start (bijv. 8:55 ingeklokt -> 9:00, en om 8:58 alweer gestopt).
  if (e) await wijzigLopend(e.id, { eind: new Date(Math.max(nuMinuut(), new Date(e.start))).toISOString() });
}

// ---------- schermen ----------

function entryRij(e) {
  const rijen = rijenVan(e.id);
  const open = C.openMin(e, rijen, S.contract_perioden);
  const tijd = e.start ? `${uur(e.start)}–${e.eind ? uur(e.eind) : '…'}` : (e.type === 'werk' ? 'duur' : 'dag');
  const delen = [];
  if (e.type !== 'werk') delen.push(TYPES[e.type]);
  if (rijen.length) delen.push(rijen.map((r) => projNaam(r.project_id)).join(', '));
  if (e.pauze_min) delen.push(`pauze ${e.pauze_min}m`);
  if (e.notitie) delen.push(e.notitie);
  const badge = e.type === 'werk' && open > 0
    ? `<span class="badge">${rijen.length ? `${C.fmt(open)} open` : 'geen project'}</span>` : '';
  return `<button class="entry" data-act="bewerk" data-id="${e.id}">
    <span class="tijd">${tijd}</span>
    <span class="wat">${esc(delen.join(' · '))} ${badge}</span>
    <span class="duur">${C.fmt(netto(e))}</span></button>`;
}

function chips(act) {
  return recenteProjecten().slice(0, 6).map((p) =>
    `<button class="klein" data-act="${act}" data-id="${p.id}">${esc(projNaam(p.id))}</button>`).join('');
}

function schermVandaag() {
  const dag = C.vandaag();
  const l = lopend();
  const vandaagMin = opDatum(dag).reduce((s, e) => s + netto(e), 0);
  const wk = C.saldo(S.entries, S.contract_perioden, C.maandag(dag), C.plusDagen(C.maandag(dag), 6));
  // Loopt de klok, dan t/m gisteren (vandaag is nog niet af); anders t/m vandaag.
  const tvtTot = lopend() ? C.plusDagen(dag, -1) : dag;
  const tvt = C.tvtSaldo(S.entries, S.contract_perioden, tvtTot);
  const openLijst = S.entries
    .filter((e) => e.datum !== dag && e.eind !== null && C.openMin(e, rijenVan(e.id), S.contract_perioden) > 0)
    .sort((a, b) => b.datum.localeCompare(a.datum));
  const lijst = opDatum(dag);

  let klok;
  if (l) {
    const rijen = rijenVan(l.id);
    klok = `<div class="status">Klok loopt<b>${C.fmt(netto(l))}</b>
        <span class="zacht">${rijen.length ? esc(rijen.map((r) => projNaam(r.project_id)).join(', ')) : 'nog geen project'}</span></div>
      <label class="rij" style="margin:-4px 0 12px;font-size:.9rem">Gestart om
        <input type="time" id="lopend-start" value="${uur(l.start)}" data-oud="${uur(l.start)}" style="width:auto;margin:0" aria-label="Starttijd lopende klok"></label>
      <button class="stop groot" data-act="stop">Stop</button>
      ${S.projecten.some((p) => p.actief) ? `<h2>${rijen.length ? 'Wissel naar' : 'Kies project'}</h2>
        <div class="chips">${chips(rijen.length ? 'wissel' : 'koppel-lopend')}</div>` : ''}`;
  } else {
    const sd = standaarddag();
    klok = `<button class="start groot" data-act="start">Start</button>
      ${S.projecten.some((p) => p.actief) ? `<h2>Start op project</h2><div class="chips">${chips('start')}</div>` : ''}
      ${lijst.length ? '' : `<div class="chips"><button data-act="standaarddag">Standaarddag ${sd.start}–${sd.eind}</button></div>`}`;
  }

  return `<h1>${esc(dagLabel(dag, { weekday: 'long', day: 'numeric', month: 'long' }))}</h1>
    <div class="tegels">
      <div class="tegel"><small>Vandaag</small><b>${C.fmt(vandaagMin)}</b></div>
      <div class="tegel"><small>Deze week</small><b>${C.fmt(wk.gewerkt)}</b><small>van ${C.fmt(wk.norm)}</small></div>
      <div class="tegel"><small>Tijd-voor-tijd</small><b class="${kleur(tvt)}">${C.fmtSaldo(tvt)}</b><small>t/m ${tvtTot === dag ? 'vandaag' : 'gisteren'}</small></div>
    </div>
    <div class="kaart">${klok}</div>
    ${lijst.length ? `<h2>Vandaag</h2><div class="kaart">${lijst.map(entryRij).join('')}</div>` : ''}
    ${store.demo ? '' : `<form class="kaart" data-form="spraak">
      <label>Zeg of typ wat je gewerkt hebt
        <input name="tekst" placeholder="gisteren half negen tot vijf, half uur pauze" autocomplete="off" required ${spraak.bezig ? 'disabled' : ''}></label>
      <div class="rij" style="margin-top:8px"><span class="groei ${spraak.melding ? 'min' : 'zacht'}" style="font-size:.85rem">${esc(spraak.melding || 'Tik op de microfoon van je toetsenbord om te dicteren.')}</span>
        <button class="primair" ${spraak.bezig ? 'disabled' : ''}>${spraak.bezig ? 'Bezig…' : 'Verwerk'}</button></div>
    </form>`}
    <div class="chips"><button data-act="nieuw" data-datum="${dag}">＋ Handmatig invoeren</button></div>
    ${openLijst.length ? `<h2>Nog toe te wijzen (${openLijst.length})</h2>
      <div class="kaart">${openLijst.slice(0, 8).map((e) =>
        `<div class="zacht" style="font-size:.8rem;margin-top:6px">${esc(dagLabel(e.datum))}</div>${entryRij(e)}`).join('')}</div>` : ''}`;
}

function schermWeek() {
  const dag = C.vandaag();
  const eind = C.plusDagen(week, 6);
  const wk = C.saldo(S.entries, S.contract_perioden, week, eind);
  // Nieuwste dag bovenaan; in de lopende week alleen t/m vandaag.
  const volgorde = DAGEN.map((_, i) => C.plusDagen(week, 6 - i)).filter((d) => d <= dag);
  const dagen = volgorde.map((d) => {
    const lijst = opDatum(d);
    const s = C.saldo(S.entries, S.contract_perioden, d, d);
    const verschil = (s.norm || s.gewerkt) && (d < dag || (d === dag && lijst.length))
      ? `<span class="${kleur(s.verschil)}">${C.fmtDecSaldo(s.verschil)}</span>` : '';
    const leeg = d < dag && s.norm > 0 && !lijst.length ? '<span class="badge">niet ingevuld</span>' : '';
    return `<div class="kaart">
      <div class="dagkop"><b>${esc(dagLabel(d))}</b> ${leeg}
        <span class="rij"><span class="zacht">${C.fmtDec(s.gewerkt)} / ${C.fmtDec(s.norm)}</span> ${verschil}
        <button class="klein" data-act="nieuw" data-datum="${d}" aria-label="Toevoegen">＋</button></span></div>
      ${lijst.map(entryRij).join('')}</div>`;
  });
  return `<div class="weeknav">
      <button data-act="week" data-stap="-7" aria-label="Vorige week">‹</button>
      <span class="groei">Week ${weeknr(week)} · ${esc(dagLabel(week, { day: 'numeric', month: 'short' }))} – ${esc(dagLabel(eind, { day: 'numeric', month: 'short' }))}</span>
      <button data-act="week" data-stap="7" aria-label="Volgende week">›</button>
    </div>
    <div class="tegels">
      <div class="tegel"><small>Gewerkt</small><b>${C.fmt(wk.gewerkt)}</b></div>
      <div class="tegel"><small>Norm</small><b>${C.fmt(wk.norm)}</b></div>
      <div class="tegel"><small>Verschil</small><b class="${kleur(wk.verschil)}">${C.fmtSaldo(wk.verschil)}</b></div>
    </div>${dagen.join('')}`;
}

function weeknr(datum) {
  const d = new Date(`${datum}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7)); // donderdag van deze week
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - jan4) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
}

// Cijfers voor één maand: per project, niet toegewezen, afwezigheid en saldo per week.
function maandCijfers() {
  const entries = S.entries.filter((e) => e.datum.startsWith(maand));
  const perProject = new Map();
  const afwezig = {};
  let gewerkt = 0, open = 0;
  for (const e of entries) {
    const n = netto(e);
    if (e.type !== 'werk') { afwezig[e.type] = (afwezig[e.type] || 0) + (e.type === 'compensatie' ? 1 : n); continue; }
    gewerkt += n;
    const rijen = rijenVan(e.id);
    open += C.openMin(e, rijen, S.contract_perioden);
    for (const r of rijen) {
      const m = C.rijMin(r, n);
      const p = perProject.get(r.project_id) || { aandeel: 0, facturabel: 0 };
      p.aandeel += m.aandeel; p.facturabel += m.facturabel;
      perProject.set(r.project_id, p);
    }
  }
  const eerste = `${maand}-01`;
  const [j, m] = maand.split('-').map(Number);
  const laatste = `${maand}-${C.pad(new Date(j, m, 0).getDate())}`;
  const grens = [laatste, C.plusDagen(C.vandaag(), -1)].sort()[0]; // saldo loopt t/m gisteren
  const weken = [];
  for (let w = C.maandag(eerste); w <= grens; w = C.plusDagen(w, 7)) {
    const van = w < eerste ? eerste : w;
    const tot = [C.plusDagen(w, 6), grens].sort()[0];
    weken.push({ nr: weeknr(w), van, tot, ...C.saldo(S.entries, S.contract_perioden, van, tot) });
  }
  return { entries, perProject, afwezig, gewerkt, open, weken, grens };
}

function schermRapport() {
  const c = maandCijfers();
  const pct = (deel, geheel) => (geheel ? `${Math.round((deel / geheel) * 100)}%` : '–');
  let fact = 0;
  const rijen = [];
  for (const k of S.klanten) {
    const ps = S.projecten.filter((p) => p.klant_id === k.id && c.perProject.has(p.id));
    if (!ps.length) continue;
    const som = ps.reduce((s, p) => ({ a: s.a + c.perProject.get(p.id).aandeel, f: s.f + c.perProject.get(p.id).facturabel }), { a: 0, f: 0 });
    fact += som.f;
    rijen.push(`<tr class="klant"><td>${esc(k.naam)}</td><td>${C.fmt(som.a)}</td><td>${C.fmt(som.f)}</td><td>${pct(som.f, som.a)}</td></tr>`);
    for (const p of ps) {
      const v = c.perProject.get(p.id);
      rijen.push(`<tr><td class="inspring">${esc(p.naam)}</td><td>${C.fmt(v.aandeel)}</td><td>${C.fmt(v.facturabel)}</td><td>${pct(v.facturabel, v.aandeel)}</td></tr>`);
    }
  }
  if (c.open) rijen.push(`<tr><td>Niet toegewezen</td><td>${C.fmt(c.open)}</td><td>–</td><td>–</td></tr>`);
  const afwezig = Object.entries(c.afwezig).map(([t, v]) =>
    `<tr><td>${TYPES[t]}</td><td>${t === 'compensatie' ? `${v}×` : C.fmt(v)}</td></tr>`).join('');
  const tvt = C.tvtSaldo(S.entries, S.contract_perioden, c.grens);
  const som = c.weken.reduce((s, w) => ({ g: s.g + w.gewerkt, n: s.n + w.norm, v: s.v + w.verschil }), { g: 0, n: 0, v: 0 });

  return `<div class="rij" style="margin-bottom:12px">
      <label class="groei">Maand<input type="month" id="maand" value="${maand}"></label>
      <button data-act="csv" style="align-self:flex-end">CSV</button>
    </div>
    <h2>Klanten en projecten</h2>
    <div class="kaart tabelwrap"><table>
      <tr><th>Klant / project</th><th>Uren</th><th>Facturabel</th><th>%</th></tr>
      ${rijen.join('') || '<tr><td colspan="4" class="zacht">Geen uren deze maand</td></tr>'}
      <tr class="totaal"><td>Totaal gewerkt</td><td>${C.fmt(c.gewerkt)}</td><td>${C.fmt(fact)}</td><td>${pct(fact, c.gewerkt)}</td></tr>
    </table></div>
    ${afwezig ? `<h2>Afwezigheid</h2><div class="kaart tabelwrap"><table>${afwezig}</table></div>` : ''}
    <h2>Saldo per week (t/m gisteren)</h2>
    <div class="kaart tabelwrap"><table>
      <tr><th>Week</th><th>Gewerkt</th><th>Norm</th><th>Verschil</th></tr>
      ${c.weken.map((w) => `<tr><td>${w.nr} <span class="zacht">${esc(dagLabel(w.van, { day: 'numeric', month: 'short' }))}</span></td>
        <td>${C.fmt(w.gewerkt)}</td><td>${C.fmt(w.norm)}</td><td class="${kleur(w.verschil)}">${C.fmtSaldo(w.verschil)}</td></tr>`).join('')}
      <tr class="totaal"><td>Maand</td><td>${C.fmt(som.g)}</td><td>${C.fmt(som.n)}</td><td class="${kleur(som.v)}">${C.fmtSaldo(som.v)}</td></tr>
      <tr><td>Tijd-voor-tijd-saldo, cumulatief</td><td></td><td></td><td class="${kleur(tvt)}"><b>${C.fmtSaldo(tvt)}</b></td></tr>
    </table></div>`;
}

function csv() {
  const { entries } = maandCijfers();
  const regels = [['datum', 'type', 'start', 'eind', 'pauze_min', 'netto_min', 'klant', 'project', 'uren_min', 'facturabel_min', 'locatie', 'notitie']];
  for (const e of entries.sort((a, b) => (a.datum + (a.start || '')).localeCompare(b.datum + (b.start || '')))) {
    const n = netto(e);
    const basis = [e.datum, e.type, e.start ? uur(e.start) : '', e.eind ? uur(e.eind) : '', e.pauze_min || 0, n];
    const staart = [e.locatie ? LOCATIES[e.locatie] ?? e.locatie : '', e.notitie || ''];
    const rijen = rijenVan(e.id);
    if (!rijen.length) regels.push([...basis, '', '', '', '', ...staart]);
    for (const r of rijen) {
      const p = project(r.project_id), m = C.rijMin(r, n);
      regels.push([...basis, klant(p?.klant_id)?.naam ?? '', p?.naam ?? '', m.aandeel, m.facturabel, ...staart]);
    }
  }
  const tekst = regels.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + tekst], { type: 'text/csv' }));
  a.download = `uren-${maand}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function schermBeheer() {
  const klantOpties = (gekozen) => S.klanten.map((k) =>
    `<option value="${k.id}" ${k.id === gekozen ? 'selected' : ''}>${esc(k.naam)}</option>`).join('');
  const veld = (tabel, r, naam, extra = '') =>
    `data-tabel="${tabel}" data-id="${r.id}" data-veld="${naam}" ${extra}`;
  const sd = standaarddag();
  return `<h1>Beheer</h1>
    ${store.demo ? '<div class="demo">Demo-modus: de data staat alleen in deze browser.</div>' : ''}
    <h2>Klanten</h2>
    <div class="kaart">
      ${S.klanten.map((k) => `<div class="rij" style="margin-bottom:8px">
        <input class="groei" value="${esc(k.naam)}" aria-label="Naam klant" ${veld('klanten', k, 'naam')}>
        <label class="rij"><input type="checkbox" style="width:auto;min-height:0" ${k.actief ? 'checked' : ''} ${veld('klanten', k, 'actief')}> actief</label></div>`).join('')}
      <form class="rij" data-form="klant"><input class="groei" name="naam" placeholder="Nieuwe klant" required>
        <button class="primair">Toevoegen</button></form>
    </div>
    <h2>Projecten</h2>
    <div class="kaart">
      ${S.projecten.map((p) => `<div class="rij" style="margin-bottom:14px">
        <input style="flex:1 1 100%" value="${esc(p.naam)}" aria-label="Naam project" ${veld('projecten', p, 'naam')}>
        <select class="groei" style="width:auto" aria-label="Klant" ${veld('projecten', p, 'klant_id')}>${klantOpties(p.klant_id)}</select>
        <input style="width:64px" inputmode="numeric" value="${p.standaard_facturabel_pct}" aria-label="Standaard facturabel procent" ${veld('projecten', p, 'standaard_facturabel_pct')}>%
        <label class="rij"><input type="checkbox" style="width:auto;min-height:0" ${p.actief ? 'checked' : ''} ${veld('projecten', p, 'actief')}> actief</label></div>`).join('')}
      ${S.klanten.length ? `<form class="rij" data-form="project">
        <input style="flex:1 1 100%" name="naam" placeholder="Nieuw project" required>
        <select class="groei" name="klant_id" style="width:auto" aria-label="Klant">${klantOpties()}</select>
        <button class="primair">Toevoegen</button></form>
        <p class="zacht" style="font-size:.85rem;margin:8px 0 0">Het percentage is het standaard facturabele deel; per registratie kun je ervan afwijken.</p>`
      : '<p class="zacht">Voeg eerst een klant toe.</p>'}
    </div>
    <h2>Contract: normuren per dag</h2>
    <div class="kaart">
      ${[...S.contract_perioden].sort((a, b) => a.geldig_vanaf.localeCompare(b.geldig_vanaf)).map((c) => `
        <label>Geldig vanaf<input type="date" value="${c.geldig_vanaf}" ${veld('contract_perioden', c, 'geldig_vanaf')}></label>
        <div class="norm7" style="margin:8px 0 14px">${DAGEN.map((d, i) =>
          `<label>${d}<input inputmode="decimal" value="${c.norm_min[i] / 60}" data-tabel="contract_perioden" data-id="${c.id}" data-norm="${i}"></label>`).join('')}</div>`).join('')}
      <button data-act="contract-nieuw">Nieuwe periode vanaf vandaag</button>
    </div>
    <h2>Afronding</h2>
    <div class="kaart">
      <label>In- en uitkloktijden afronden op
        <select id="afronding">${[[15, 'kwartier (8:53 wordt 9:00)'], [5, '5 minuten (8:53 wordt 8:55)'], [1, 'niet afronden']].map(([w, t]) =>
          `<option value="${w}" ${(S.instellingen[0]?.afronding_min ?? 15) === w ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <p class="zacht" style="font-size:.85rem;margin:8px 0 0">Naar de dichtstbijzijnde tijd. Geldt voor de app, Siri en klokken op locatie; tijden die je zelf invult blijven zoals ze zijn.</p>
    </div>
    <h2>Standaarddag</h2>
    <div class="kaart raster" id="standaarddag">
      <label>Start<input type="time" name="start" value="${sd.start}"></label>
      <label>Eind<input type="time" name="eind" value="${sd.eind}"></label>
      <label class="breed">Pauze (minuten)<input inputmode="numeric" name="pauze" value="${sd.pauze}"></label>
    </div>
    ${store.demo ? '' : `<h2>Meldingen</h2><div class="kaart">${meldingenBlok()}</div>`}
    ${store.demo ? '' : `<h2>Back-up naar pCloud</h2><div class="kaart">${backupBlok()}</div>`}
    ${store.demo ? '' : `<h2>Siri-opdrachten</h2>
    <div class="kaart">
      ${S.api_tokens.map((t) => `<div class="rij" style="margin-bottom:8px"><span class="groei">${esc(t.naam)}
        <span class="zacht" style="font-size:.85rem">· ${t.laatst_gebruikt ? `laatst gebruikt ${esc(dagLabel(t.laatst_gebruikt.slice(0, 10)))}` : 'nog niet gebruikt'}</span></span>
        <button class="klein gevaar" data-act="token-weg" data-id="${t.id}">Intrekken</button></div>`).join('')}
      ${nieuwToken ? `<p style="margin:0 0 4px">Kopieer dit token nu; het wordt niet opnieuw getoond.</p>
        <div class="token">${esc(nieuwToken)}</div>
        <p class="zacht" style="font-size:.85rem;margin:8px 0 4px">Adres voor de opdrachten:</p>
        <div class="token">${esc(store.functieUrl)}</div>` : ''}
      <div class="rij"><button data-act="token-nieuw">Nieuw token</button>
        <a class="zacht" style="font-size:.85rem" href="https://github.com/basvanoort/uren/blob/main/docs/siri.md" target="_blank" rel="noopener">Zo maak je de opdrachten</a></div>
    </div>` + `<h2>Account</h2><div class="kaart rij"><span class="groei">${esc(sessie.email)}</span>
      <button data-act="logout">Uitloggen</button></div>`}
    <p class="zacht" style="font-size:.8rem;text-align:center;margin:20px 0 0">Versie ${esc(VERSIE)}</p>`;
}

function schermLogin(bericht = '') {
  $('#tabs').hidden = true;
  $('#scherm').innerHTML = `<h1>Uren</h1>
    <form class="kaart" data-form="login" style="display:grid;gap:10px">
      <label>E-mail<input type="email" name="email" autocomplete="username" required></label>
      <label>Wachtwoord<input type="password" name="wachtwoord" autocomplete="current-password" minlength="8" required></label>
      <button class="primair" name="actie" value="login">Inloggen</button>
      <button name="actie" value="registreer">Account aanmaken</button>
      <p class="zacht" style="margin:0">${esc(bericht)}</p>
    </form>`;
}

function render() {
  if (!sessie) return schermLogin();
  $('#tabs').hidden = false;
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('actief', b.dataset.tab === tab);
  const schermen = { vandaag: schermVandaag, week: schermWeek, rapport: schermRapport, beheer: schermBeheer };
  $('#scherm').innerHTML = schermen[tab]();
  werkBadgeBij();
  vraagNogAanHetWerk();
}

// Ochtendvraag na 08:30 op een werkdag zonder registratie (zie C.moetOchtendVragen).
function vraagAlAanHetWerk() {
  if ($('#dlg').open) return;
  if (!C.moetOchtendVragen({ entries: S.entries, contracten: S.contract_perioden, beantwoord: S.instellingen[0]?.ochtend_beantwoord ?? null })) return;
  const begin = standaarddag().start; // standaard 08:30, in te stellen onder Beheer → Standaarddag
  const startOm = new Date(`${C.vandaag()}T${begin}:00`);
  const kanStandaard = /^\d\d:\d\d$/.test(begin) && startOm < new Date();
  $('#dlg').innerHTML = `<form method="dialog" data-vraag tabindex="-1" autofocus style="outline:none">
    <h1 style="margin-top:0">Ben je al aan het werk en vergeten in te checken?</h1>
    <div style="display:grid;gap:8px;margin-top:16px">
      <button type="button" data-act="dlg-ochtend-nee">Nee</button>
      <button type="button" class="start" data-act="dlg-ochtend-ja">Ja, start nu</button>
      ${kanStandaard ? `<button type="button" class="start" data-act="dlg-ochtend-om" data-tijd="${startOm.toISOString()}">Ja, ik ben om ${begin} begonnen</button>` : ''}
    </div></form>`;
  $('#dlg').showModal();
}

// Na 17:30 met een lopende klok: vraag of je nog aan het werk bent (zie C.moetVragen).
function vraagNogAanHetWerk() {
  const l = lopend();
  if (!l || !C.moetVragen(l) || $('#dlg').open) return vraagAlAanHetWerk();
  const eind = standaarddag().eind; // standaard 17:00
  const stopOm = new Date(`${l.datum}T${eind}:00`); // eindtijd op de dag waarop de klok startte
  const kanStandaard = /^\d\d:\d\d$/.test(eind) && stopOm > new Date(l.start) && stopOm < new Date();
  if (l.datum !== C.vandaag()) {
    // Klok loopt sinds een eerdere dag: vrijwel altijd vergeten te stoppen. Geen "Ja" bovenaan,
    // zodat je hem niet per ongeluk verlengt als je denkt dat het de ochtendvraag is.
    const dag = esc(dagLabel(l.datum, { weekday: 'long', day: 'numeric', month: 'long' }));
    $('#dlg').innerHTML = `<form method="dialog" data-vraag tabindex="-1" autofocus style="outline:none">
      <h1 style="margin-top:0">Je klok loopt nog sinds ${dag}, ${uur(l.start)}</h1>
      <p class="zacht" style="margin:0 0 16px">Dat is ${C.fmt(netto(l))}. Waarschijnlijk ben je vergeten te stoppen. Wanneer ben je gestopt?</p>
      <div style="display:grid;gap:8px">
        ${kanStandaard ? `<button type="button" class="stop" data-act="dlg-nog-om" data-tijd="${stopOm.toISOString()}">Op ${dag} om ${eind}</button>` : ''}
        <button type="button" ${kanStandaard ? '' : 'class="stop"'} data-act="dlg-nog-anders">Andere eindtijd kiezen…</button>
        <button type="button" data-act="dlg-nog-ja">Ik werk sinds ${dag} door</button>
      </div></form>`;
    $('#dlg').showModal();
    return;
  }
  $('#dlg').innerHTML = `<form method="dialog" data-vraag tabindex="-1" autofocus style="outline:none">
    <h1 style="margin-top:0">Ben je nog aan het werk?</h1>
    <p class="zacht" style="margin:0 0 16px">De klok loopt sinds ${uur(l.start)}${l.datum !== C.vandaag() ? ` (${esc(dagLabel(l.datum))})` : ''}: ${C.fmt(netto(l))}.</p>
    <div style="display:grid;gap:8px">
      <button type="button" class="start" data-act="dlg-nog-ja">Ja</button>
      <button type="button" class="stop" data-act="dlg-nog-nee">Nee, stop nu</button>
      ${kanStandaard ? `<button type="button" data-act="dlg-nog-om" data-tijd="${stopOm.toISOString()}">Nee, ik ben om ${eind} gestopt</button>` : ''}
    </div></form>`;
  $('#dlg').showModal();
}

// Badge op het app-icoon zolang er een klok loopt (iOS: alleen met meldingen aan).
async function werkBadgeBij() {
  try {
    if (!('setAppBadge' in navigator)) return;
    if (lopend()) { await navigator.setAppBadge(1); diag.badge = 'gezet'; } else { await navigator.clearAppBadge(); diag.badge = 'gewist'; }
  } catch (e) { diag.badge = `mislukt: ${e.message}`; }
}

// ---------- meldingen ----------

function pushOndersteund() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

async function laadPushAbo() {
  if (!pushOndersteund()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    push.abo = await reg.pushManager.getSubscription();
  } catch { push.abo = null; }
  try {
    const r = await (await caches.open('uren-diag')).match('laatste-push');
    diag.laatstePush = r ? await r.json() : null;
  } catch { /* geen cache beschikbaar */ }
}

function meldingenBlok() {
  const m = push.melding ? `<p class="${push.fout ? 'min' : 'plus'}" style="margin:0 0 8px">${esc(push.melding)}</p>` : '';
  const uitleg = '<p style="margin:0 0 10px">Om 17:30 een melding als de klok dan nog loopt ("Ben je nog aan het werk?"), en een badge op het app-icoon zolang de klok loopt.</p>';
  if (!pushOndersteund()) {
    return `${uitleg}<p class="zacht" style="margin:0">Op de iPhone werkt dit alleen als je Uren opent vanaf je beginscherm (iOS 16.4 of nieuwer).</p>`;
  }
  if (Notification.permission === 'denied') {
    return `${uitleg}<p class="min" style="margin:0">Meldingen zijn geblokkeerd. Zet ze aan via Instellingen → Meldingen → Uren.</p>`;
  }
  const opgeslagen = push.abo && S.push_abonnementen.some((a) => a.endpoint === push.abo.endpoint);
  if (Notification.permission === 'granted' && opgeslagen) {
    const lp = diag.laatstePush;
    const regel = (k, v) => `<div class="rij" style="font-size:.85rem"><span class="zacht" style="min-width:9.5em">${k}</span><span class="groei">${esc(v)}</span></div>`;
    const inst = S.instellingen[0];
    return `${m}<p style="margin:0 0 10px">Meldingen staan aan op dit apparaat. Om 17:30 krijg je een melding als de klok nog loopt.</p>
      <label class="rij" style="margin:0 0 12px;font-size:.9rem;color:var(--tekst)"><input type="checkbox" id="klok-meldingen" style="width:auto;height:auto" ${inst?.klok_meldingen !== false ? 'checked' : ''}>
        <span class="groei">Ook een melding bij elk in- en uitklokken (houdt de badge bij, ook als je via Siri of je locatie klokt)</span></label>
      <div class="rij"><button data-act="push-test">Stuur testmelding</button><button data-act="push-diag">Ververs controle</button>
        <button class="gevaar" data-act="push-uit">Uitzetten</button></div>
      <div style="margin-top:12px;display:grid;gap:4px">
        ${regel('Laatst ontvangen', lp ? `${tijdstip(new Date(lp.tijd).toISOString())} · ${lp.titel}` : 'nog geen melding op dit apparaat')}
        ${regel('Badge bij melding', lp ? lp.badge : '–')}
        ${regel('Badge vanuit app', diag.badge)}
        ${regel('Badge-functie', 'setAppBadge' in navigator ? 'aanwezig' : 'ontbreekt')}
        ${regel('Weergave', matchMedia('(display-mode: standalone)').matches ? 'app op beginscherm' : 'browser')}
      </div>`;
  }
  return `${m}${uitleg}<button class="primair" data-act="push-aan">Zet meldingen aan</button>`;
}

function sleutelBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '='));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function pushAan() {
  try {
    const toestemming = await Notification.requestPermission(); // eerste await: telt als tik
    if (toestemming !== 'granted') throw new Error('Je hebt geen toestemming gegeven voor meldingen.');
    const reg = await navigator.serviceWorker.ready;
    const res = await store.functie({ actie: 'push-sleutel' });
    if (res.fout || !res.sleutel) throw new Error(res.bericht || 'Geen sleutel ontvangen.');
    const abo = await reg.pushManager.getSubscription()
      || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: sleutelBytes(res.sleutel) });
    const j = abo.toJSON();
    const bestaand = S.push_abonnementen.find((a) => a.endpoint === j.endpoint);
    await bewaar('push_abonnementen', {
      id: bestaand?.id ?? uid(), endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
      apparaat: /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'browser',
    });
    push = { abo, melding: 'Meldingen staan aan.', fout: false };
    werkBadgeBij();
  } catch (e) {
    push = { ...push, melding: e.message, fout: true };
  }
  render();
}

async function pushUit() {
  try {
    const rij = S.push_abonnementen.find((a) => a.endpoint === push.abo?.endpoint);
    if (rij) await verwijder('push_abonnementen', rij.id);
    await push.abo?.unsubscribe();
    push = { abo: null, melding: 'Meldingen staan uit op dit apparaat.', fout: false };
  } catch (e) { push = { ...push, melding: e.message, fout: true }; }
  try { await navigator.clearAppBadge?.(); } catch { /* niet ondersteund */ }
  render();
}

// ---------- back-up naar pCloud ----------

const tijdstip = (iso) => new Date(iso).toLocaleString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

async function backupVraag(actie, extra = {}) {
  try {
    const res = await store.functie({ actie, ...extra });
    backup = res.fout ? { ...(backup || {}), bezig: '', melding: res.bericht, fout: true } : { ...res, melding: res.bericht };
  } catch (e) {
    backup = { ...(backup || {}), bezig: '', melding: e.message, fout: true };
  }
  if (tab === 'beheer') render();
}

function backupBlok() {
  if (!PCLOUD_CLIENT_ID) return '<p class="zacht" style="margin:0">Nog niet ingesteld: er is nog geen pCloud-app aan Uren gekoppeld.</p>';
  if (backup === null) { backup = { bezig: 'Status ophalen…' }; backupVraag('backup-status'); }
  const melding = backup.melding ? `<p class="${backup.fout ? 'min' : 'plus'}" style="margin:0 0 8px">${esc(backup.melding)}</p>` : '';
  if (backup.bezig) return `<p class="zacht" style="margin:0">${esc(backup.bezig)}</p>`;
  if (!backup.gekoppeld) {
    return `${melding}<p style="margin:0 0 10px">Elke nacht komt er een kopie van al je gegevens in je pCloud, in de map "Uren backup". De laatste 60 dagen blijven bewaard.</p>
      <button class="primair" data-act="backup-koppel">Koppel pCloud</button>`;
  }
  return `${melding}<p style="margin:0 0 6px">Gekoppeld${backup.pcloud_email ? ` met ${esc(backup.pcloud_email)}` : ''}. Elke nacht rond 03:15 komt er een back-up in de map "${esc(backup.map)}".</p>
    <p class="zacht" style="margin:0 0 6px;font-size:.9rem">Laatste back-up: ${backup.laatste_backup ? `${esc(tijdstip(backup.laatste_backup))} (${esc(backup.laatste_bestand)})` : 'nog geen'}</p>
    ${backup.laatste_fout ? `<p class="min" style="margin:0 0 6px;font-size:.9rem">Laatste poging mislukt (${esc(tijdstip(backup.laatste_poging))}): ${esc(backup.laatste_fout)}</p>` : ''}
    <div class="rij" style="margin-top:10px"><button data-act="backup-nu">Nu een back-up maken</button>
      <button class="gevaar" data-act="backup-ontkoppel">Ontkoppelen</button></div>`;
}

// Koppelen zonder doorsturen (pCloud "poll_token"): pCloud opent in een nieuw venster en de app
// vraagt intussen bij beide pCloud-servers of je toestemming hebt gegeven. Daardoor werkt dit ook
// vanuit de app op het beginscherm, die geen opslag deelt met Safari.
async function koppelPcloud() {
  const requestId = [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const q = new URLSearchParams({ client_id: PCLOUD_CLIENT_ID, response_type: 'poll_token', request_id: requestId });
  window.open(`https://my.pcloud.com/oauth2/authorize?${q}`, '_blank'); // vóór de eerste await: telt als tik
  backup = { ...backup, bezig: 'Geef in het pCloud-venster toestemming en kom daarna terug naar deze app…', melding: '' };
  render();
  const eind = Date.now() + 10 * 60000;
  let klaar = false;
  const vraag = async (host, locationid) => {
    while (!klaar && Date.now() < eind) {
      try {
        const r = await fetch(`https://${host}/oauth2_token?${new URLSearchParams({ client_id: PCLOUD_CLIENT_ID, request_id: requestId })}`);
        const d = await r.json();
        if (d.result === 0 && d.access_token) return { access_token: d.access_token, locationid: d.locationid ?? locationid };
      } catch { /* nog geen toestemming, of de app stond even op de achtergrond */ }
      await new Promise((ok) => setTimeout(ok, 2000));
    }
    throw new Error('geen token');
  };
  try {
    const token = await Promise.any([vraag('eapi.pcloud.com', 2), vraag('api.pcloud.com', 1)]);
    klaar = true;
    backup = { ...backup, bezig: 'Gekoppeld; eerste back-up maken…' };
    render();
    await backupVraag('backup-koppel', token);
  } catch {
    klaar = true;
    backup = { ...backup, bezig: '', melding: 'Koppelen is niet gelukt of duurde te lang. Probeer het opnieuw.', fout: true };
    render();
  }
}

// ---------- bewerkvenster ----------

// entry = bestaande registratie; concept = voorstel uit spraakinvoer; anders een lege regel op datum.
function openDlg(entry, datum, concept) {
  const c = concept?.entry;
  const e = entry ? { ...entry } : c ? {
    id: uid(), datum: c.datum, type: c.type, duur_min: c.duur_min, pauze_min: c.pauze_min,
    locatie: c.locatie, notitie: c.notitie, bron: 'spraak',
    start: c.start ? isoVan(c.datum, c.start) : null,
    eind: c.start && c.eind ? isoVan(c.eind <= c.start ? C.plusDagen(c.datum, 1) : c.datum, c.eind) : null,
  } : {
    id: uid(), datum, type: 'werk', start: null, eind: null, duur_min: null,
    pauze_min: 0, locatie: null, notitie: '', bron: 'app',
  };
  const bron = concept ? concept.rijen.map((r) => ({ id: uid(), ...r })) : rijenVan(e.id);
  dlg = {
    nieuw: !entry,
    e,
    v: { // formulierwaarden als tekst
      datum: e.datum, type: e.type, start: e.start ? uur(e.start) : '', eind: e.eind ? uur(e.eind) : '',
      duur: e.duur_min != null ? C.fmt(e.duur_min) : '', pauze: String(e.pauze_min || 0),
      locatie: e.locatie || '', notitie: e.notitie || '',
    },
    rijen: bron.map((r) => ({
      id: r.id, project_id: r.project_id,
      aandeel: r.aandeel_min != null ? C.fmt(r.aandeel_min) : String(r.aandeel_pct),
      aandeelEenheid: r.aandeel_min != null ? 'uur' : 'pct',
      fact: r.facturabel_min != null ? C.fmt(r.facturabel_min) : String(r.facturabel_pct),
      factEenheid: r.facturabel_min != null ? 'uur' : 'pct',
    })),
    fout: '',
  };
  tekenDlg();
  $('#dlg').showModal();
}

function tekenDlg() {
  const { v, rijen } = dlg;
  const opties = (obj, gekozen) => Object.entries(obj).map(([k, t]) =>
    `<option value="${k}" ${k === gekozen ? 'selected' : ''}>${t}</option>`).join('');
  const eenheid = (naam, i, gekozen) => `<select name="${naam}${i}" aria-label="Eenheid">
    <option value="pct" ${gekozen === 'pct' ? 'selected' : ''}>%</option>
    <option value="uur" ${gekozen === 'uur' ? 'selected' : ''}>uur</option></select>`;
  const keuze = S.projecten.filter((p) => p.actief || rijen.some((r) => r.project_id === p.id));
  $('#dlg').innerHTML = `<form method="dialog" id="dlgform" tabindex="-1" autofocus style="outline:none">
    <div class="raster">
      <label>Datum<input type="date" name="datum" value="${v.datum}" required></label>
      <label>Soort<select name="type">${opties(TYPES, v.type)}</select></label>
      <label>Start<input type="time" name="start" value="${v.start}"></label>
      <label>Eind<input type="time" name="eind" value="${v.eind}"></label>
      <label>Pauze (min)<input inputmode="numeric" name="pauze" value="${esc(v.pauze)}"></label>
      <label>Of alleen duur<input name="duur" placeholder="bijv. 1:30" value="${esc(v.duur)}"></label>
      <label>Locatie<select name="locatie">${opties(LOCATIES, v.locatie)}</select></label>
      <label>Notitie<input name="notitie" value="${esc(v.notitie)}"></label>
    </div>
    ${v.type === 'werk' ? `<h2>Projecten</h2>
      ${rijen.map((r, i) => `<div class="vrij">
        <div class="breed rij"><select class="groei" name="project${i}" data-wijzig="project" data-i="${i}" aria-label="Project">
          ${keuze.map((p) => `<option value="${p.id}" ${p.id === r.project_id ? 'selected' : ''}>${esc(projNaam(p.id))}</option>`).join('')}</select>
          <button type="button" class="klein gevaar" data-act="rij-weg" data-i="${i}" aria-label="Project verwijderen">✕</button></div>
        <label>Aandeel<span class="duo"><input name="aandeel${i}" value="${esc(r.aandeel)}">${eenheid('aandeelEenheid', i, r.aandeelEenheid)}</span></label>
        <label>Facturabel<span class="duo"><input name="fact${i}" value="${esc(r.fact)}">${eenheid('factEenheid', i, r.factEenheid)}</span></label>
      </div>`).join('')}
      ${keuze.length ? '<div class="chips"><button type="button" class="klein" data-act="rij-erbij">＋ Project</button></div>'
        : '<p class="zacht">Nog geen projecten. Voeg ze toe onder Beheer.</p>'}` : ''}
    <p class="min" style="margin:12px 0 0">${esc(dlg.fout)}</p>
    <div class="knoppen">
      ${dlg.nieuw ? '' : '<button type="button" class="gevaar" data-act="entry-weg">Verwijderen</button>'}
      <button type="button" data-act="dlg-sluit">Annuleren</button>
      <button type="button" class="primair" data-act="dlg-bewaar">Bewaren</button>
    </div></form>`;
}

// Neemt de getypte waarden over in dlg, zodat opnieuw tekenen niets weggooit.
function leesDlg() {
  const f = new FormData($('#dlgform'));
  for (const k of Object.keys(dlg.v)) if (f.has(k)) dlg.v[k] = f.get(k);
  dlg.rijen.forEach((r, i) => {
    if (!f.has(`project${i}`)) return;
    r.project_id = f.get(`project${i}`);
    r.aandeel = f.get(`aandeel${i}`); r.aandeelEenheid = f.get(`aandeelEenheid${i}`);
    r.fact = f.get(`fact${i}`); r.factEenheid = f.get(`factEenheid${i}`);
  });
}

// Zet tekst + eenheid om naar { pct, min }; null bij ongeldige invoer.
function waarde(tekst, eenheid) {
  if (eenheid === 'uur') { const m = C.parseDuur(tekst); return m == null ? null : { pct: null, min: m }; }
  const p = Number(String(tekst).replace(',', '.'));
  return tekst === '' || !(p >= 0 && p <= 100) ? null : { pct: p, min: null };
}

async function bewaarDlg() {
  leesDlg();
  const { v, e } = dlg;
  const fout = (t) => { dlg.fout = t; tekenDlg(); };
  if (!v.datum) return fout('Vul een datum in.');
  const nieuw = { ...e, datum: v.datum, type: v.type, pauze_min: parseInt(v.pauze, 10) || 0, locatie: v.locatie || null, notitie: v.notitie.trim() };
  if (v.start) {
    nieuw.start = isoVan(v.datum, v.start);
    nieuw.eind = v.eind ? isoVan(v.eind <= v.start ? C.plusDagen(v.datum, 1) : v.datum, v.eind) : null;
    nieuw.duur_min = null;
    const ander = lopend();
    if (!nieuw.eind && ander && ander.id !== e.id) return fout('Er loopt al een klok. Vul een eindtijd in.');
  } else {
    if (v.eind) return fout('Vul ook een starttijd in, of gebruik alleen duur.');
    nieuw.start = nieuw.eind = null;
    nieuw.duur_min = v.duur ? C.parseDuur(v.duur) : null;
    if (v.duur && nieuw.duur_min == null) return fout('Duur niet herkend. Gebruik bijvoorbeeld 1:30 of 1,5.');
    if (v.type === 'werk' && nieuw.duur_min == null) return fout('Vul kloktijden of een duur in.');
  }
  const rijen = [];
  for (const r of v.type === 'werk' ? dlg.rijen : []) {
    const a = waarde(r.aandeel, r.aandeelEenheid), f = waarde(r.fact, r.factEenheid);
    if (!a || !f) return fout('Aandeel of facturabel niet herkend. Gebruik een percentage (0–100) of uren zoals 1:30.');
    rijen.push({ id: r.id, entry_id: e.id, project_id: r.project_id, aandeel_pct: a.pct, aandeel_min: a.min, facturabel_pct: f.pct, facturabel_min: f.min });
  }
  $('#dlg').close();
  await bewaar('entries', nieuw);
  for (const oud of rijenVan(e.id)) if (!rijen.some((r) => r.id === oud.id)) await verwijder('verdeling', oud.id);
  for (const r of rijen) await bewaar('verdeling', { ...S.verdeling.find((x) => x.id === r.id), ...r });
  render();
}

// ---------- gebeurtenissen ----------

const acties = {
  async start(d) { await start(d.id); },
  async stop() { await stop(); },
  async wissel(d) { await stop(); await start(d.id); },
  async 'koppel-lopend'(d) { await koppel(lopend().id, d.id); },
  async standaarddag() {
    const sd = standaarddag(), dag = C.vandaag();
    await bewaar('entries', {
      id: uid(), datum: dag, type: 'werk', start: isoVan(dag, sd.start), eind: isoVan(dag, sd.eind),
      duur_min: null, pauze_min: Number(sd.pauze) || 0, locatie: null, notitie: '', bron: 'app',
    });
  },
  nieuw(d) { openDlg(null, d.datum); },
  bewerk(d) { openDlg(S.entries.find((e) => e.id === d.id)); },
  week(d) { week = C.plusDagen(week, Number(d.stap)); },
  csv() { csv(); },
  async logout() { await store.logout(); sessie = null; },
  async 'contract-nieuw'() {
    const dag = C.vandaag();
    const laatste = [...S.contract_perioden].sort((a, b) => b.geldig_vanaf.localeCompare(a.geldig_vanaf))[0];
    if (laatste && laatste.geldig_vanaf >= dag) return;
    if (laatste) await bewaar('contract_perioden', { ...laatste, geldig_tot: C.plusDagen(dag, -1) });
    await bewaar('contract_perioden', { id: uid(), geldig_vanaf: dag, geldig_tot: null, norm_min: laatste ? [...laatste.norm_min] : [480, 480, 480, 480, 480, 0, 0] });
  },
  async 'token-nieuw'() {
    const token = `uren_${[...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    await bewaar('api_tokens', {
      id: uid(), naam: `Siri (${dagLabel(C.vandaag(), { day: 'numeric', month: 'short' })})`,
      token_hash: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''),
      laatst_gebruikt: null,
    });
    nieuwToken = token;
  },
  async 'token-weg'(d) { nieuwToken = ''; await verwijder('api_tokens', d.id); },
  'backup-koppel'() { koppelPcloud(); return 'geen-render'; },
  'push-aan'() { pushAan(); return 'geen-render'; },
  'push-uit'() { pushUit(); return 'geen-render'; },
  async 'push-diag'() { await laadPushAbo(); },
  async 'push-test'() {
    try {
      const res = await store.functie({ actie: 'push-test' });
      push = { ...push, melding: res.bericht, fout: Boolean(res.fout) };
    } catch (e) { push = { ...push, melding: e.message, fout: true }; }
  },
  'backup-nu'() { backup = { ...backup, bezig: 'Back-up maken…', melding: '' }; render(); backupVraag('backup-nu'); return 'geen-render'; },
  'backup-ontkoppel'() {
    if (!confirm('pCloud ontkoppelen? Er worden dan geen nachtelijke back-ups meer gemaakt. Bestaande back-ups blijven in pCloud staan.')) return 'geen-render';
    backup = { ...backup, bezig: 'Ontkoppelen…', melding: '' }; render(); backupVraag('backup-ontkoppel'); return 'geen-render';
  },
  async 'dlg-ochtend-nee'() {
    $('#dlg').close();
    await bewaar('instellingen', { ...(S.instellingen[0] || { id: uid(), klok_meldingen: true }), ochtend_beantwoord: C.vandaag() });
    render();
  },
  async 'dlg-ochtend-ja'() { $('#dlg').close(); await start(); render(); },
  async 'dlg-ochtend-om'(d) { $('#dlg').close(); await start(null, d.tijd); render(); },
  async 'dlg-nog-ja'() { $('#dlg').close(); const l = lopend(); if (l) await wijzigLopend(l.id, { bevestigd_op: new Date().toISOString() }); render(); },
  async 'dlg-nog-nee'() { $('#dlg').close(); await stop(); render(); },
  async 'dlg-nog-om'(d) { $('#dlg').close(); const l = lopend(); if (l) await wijzigLopend(l.id, { eind: d.tijd }); render(); },
  'dlg-nog-anders'() { $('#dlg').close(); const l = lopend(); if (l) openDlg(l); return 'geen-render'; },
  'dlg-sluit'() { $('#dlg').close(); },
  'dlg-bewaar'() { return bewaarDlg(); },
  async 'entry-weg'() { $('#dlg').close(); await verwijder('entries', dlg.e.id); },
  'rij-erbij'() {
    leesDlg();
    const p = recenteProjecten()[0];
    const eerste = !dlg.rijen.length;
    dlg.rijen.push({
      id: uid(), project_id: p.id, aandeel: eerste ? '100' : '', aandeelEenheid: eerste ? 'pct' : 'uur',
      fact: String(p.standaard_facturabel_pct), factEenheid: 'pct',
    });
    tekenDlg(); return 'geen-render';
  },
  'rij-weg'(d) { leesDlg(); dlg.rijen.splice(Number(d.i), 1); tekenDlg(); return 'geen-render'; },
};

document.addEventListener('click', async (ev) => {
  const tabKnop = ev.target.closest('#tabs button');
  if (tabKnop) { tab = tabKnop.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const el = ev.target.closest('[data-act]');
  if (!el || !acties[el.dataset.act]) return;
  if ((await acties[el.dataset.act](el.dataset)) !== 'geen-render' && !el.dataset.act.startsWith('dlg-')) render();
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.id === 'maand' && el.value) { maand = el.value; return render(); }
  if (el.id === 'afronding') {
    const inst = S.instellingen[0];
    await bewaar('instellingen', { ...(inst || { id: uid(), klok_meldingen: true }), afronding_min: Number(el.value) });
    return;
  }
  if (el.id === 'klok-meldingen') {
    const inst = S.instellingen[0];
    await bewaar('instellingen', { ...(inst || { id: uid() }), klok_meldingen: el.checked });
    return;
  }
  if (el.closest('#standaarddag')) {
    const blok = el.closest('#standaarddag');
    const sd = Object.fromEntries([...blok.querySelectorAll('input')].map((i) => [i.name, i.value]));
    try { localStorage.setItem('uren-standaarddag', JSON.stringify(sd)); } catch { /* privémodus */ }
    return;
  }
  if (el.dataset.wijzig === 'project') { // ander project gekozen: neem zijn standaardpercentage over
    leesDlg();
    const r = dlg.rijen[Number(el.dataset.i)];
    r.fact = String(project(r.project_id).standaard_facturabel_pct); r.factEenheid = 'pct';
    return tekenDlg();
  }
  if (el.name === 'type' && el.closest('#dlgform')) { leesDlg(); return tekenDlg(); }
  if (!el.dataset.tabel) return;
  const rij = { ...S[el.dataset.tabel].find((r) => r.id === el.dataset.id) };
  if (el.dataset.norm != null) {
    const min = C.parseDuur(el.value);
    if (min == null) return render();
    rij.norm_min = rij.norm_min.map((m, i) => (i === Number(el.dataset.norm) ? min : m));
  } else if (el.type === 'checkbox') rij[el.dataset.veld] = el.checked;
  else if (el.dataset.veld === 'standaard_facturabel_pct') rij[el.dataset.veld] = Math.min(100, Math.max(0, parseInt(el.value, 10) || 0));
  else if (!el.value.trim()) return render(); // lege naam of datum: terug naar de oude waarde
  else rij[el.dataset.veld] = el.value.trim();
  await bewaar(el.dataset.tabel, rij);
});

// Starttijd van de lopende klok: één tik opent het tijdwiel. Opslaan gebeurt pas als het wiel
// sluit (focusout), niet bij 'change': iOS meldt elke draai aan het wiel al als wijziging.
document.addEventListener('focusout', async (ev) => {
  const el = ev.target;
  if (el.id !== 'lopend-start') return;
  const l = lopend();
  if (!l || !el.value || el.value === el.dataset.oud) return render();
  const nieuw = new Date(`${l.datum}T${el.value}:00`);
  if (nieuw > new Date()) { toon('De starttijd kan niet in de toekomst liggen.'); return render(); }
  await wijzigLopend(l.id, { start: nieuw.toISOString() });
  render();
});

document.addEventListener('submit', async (ev) => {
  const form = ev.target.closest('[data-form]');
  if (!form) return;
  ev.preventDefault();
  const f = new FormData(form, ev.submitter);
  if (form.dataset.form === 'klant') await bewaar('klanten', { id: uid(), naam: f.get('naam').trim(), actief: true });
  if (form.dataset.form === 'project') {
    await bewaar('projecten', { id: uid(), klant_id: f.get('klant_id'), naam: f.get('naam').trim(), standaard_facturabel_pct: 100, actief: true });
  }
  if (form.dataset.form === 'spraak') {
    spraak = { bezig: true, melding: '' };
    render();
    try {
      const res = await store.functie({ actie: 'parse', tekst: f.get('tekst'), standaarddag: standaarddag() });
      spraak = { bezig: false, melding: res.fout ? res.bericht : '' };
      render();
      if (!res.fout) openDlg(null, null, res.concept);
    } catch (e) { spraak = { bezig: false, melding: e.message }; render(); }
    return;
  }
  if (form.dataset.form === 'login') {
    try {
      if (f.get('actie') === 'registreer') {
        const direct = await store.registreer(f.get('email'), f.get('wachtwoord'));
        if (!direct) return schermLogin('Account aangemaakt. Bevestig via de link in je mail en log daarna hier in.');
      } else await store.login(f.get('email'), f.get('wachtwoord'));
    } catch (e) { return schermLogin(e.message); }
    return begin();
  }
  render();
});

async function begin() {
  sessie = await store.sessie();
  if (sessie) {
    S = await store.laad();
    if (!S.contract_perioden.length) {
      await bewaar('contract_perioden', { id: uid(), geldig_vanaf: '2026-12-01', geldig_tot: null, norm_min: [480, 480, 480, 480, 480, 0, 0] });
    }
  }
  render();
}

store = await maakStore();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* zonder service worker geen meldingen */ });
await begin();
laadPushAbo().then(() => { if (tab === 'beheer') render(); });

// Terug naar de app (bijv. na inklokken via Siri): gegevens opnieuw ophalen.
// Een openstaande vraag (17:30, ochtend) wordt gesloten en na het ophalen opnieuw beoordeeld:
// een vraag van gisteren mag niet beantwoord worden met de stand van gisteren.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !sessie) return;
  const vraagOpen = $('#dlg').open && $('#dlg [data-vraag]');
  if (vraagOpen) $('#dlg').close();
  else if ($('#dlg').open) return; // bewerkvenster: niet storen
  if (document.activeElement?.matches?.('#scherm input')) return;
  try { S = await store.laad(); } catch { /* geen verbinding: oude stand houden */ }
  render();
});
// Houd de lopende klok en de dagwissel bij zonder een open venster te verstoren.
setInterval(() => {
  const typt = document.activeElement?.matches?.('#scherm input');
  if (sessie && tab === 'vandaag' && !$('#dlg').open && !typt && !spraak.bezig) render();
}, 30000);
