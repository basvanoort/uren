// Uren – widget voor de iPhone via de gratis app Scriptable.
// Toont op het vergrendelscherm (of beginscherm) of de klok loopt, met een tikkende timer.
// Instellen: zie docs/widget.md. Het token wordt in de iOS-sleutelhanger bewaard, niet in dit script.

const ADRES = 'https://ufandoutisuqwgpvwpsx.supabase.co/functions/v1/uren';
const APP = 'https://basvanoort.github.io/uren/';
const SLEUTEL = 'uren-token';

async function haalToken() {
  if (Keychain.contains(SLEUTEL)) return Keychain.get(SLEUTEL);
  if (config.runsInWidget) return null; // vragen kan alleen in de app zelf
  const a = new Alert();
  a.title = 'Uren-token';
  a.message = 'Plak het token uit Uren → Beheer → Siri-opdrachten (begint met uren_).';
  a.addSecureTextField('uren_…');
  a.addAction('Bewaar');
  a.addCancelAction('Annuleer');
  if ((await a.presentAlert()) === -1) return null;
  const token = a.textFieldValue(0).trim();
  if (!token.startsWith('uren_')) throw new Error('Dit is geen Uren-token.');
  Keychain.set(SLEUTEL, token);
  return token;
}

async function haalStatus(token) {
  const r = new Request(ADRES);
  r.method = 'POST';
  r.headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  r.body = JSON.stringify({ actie: 'status' });
  r.timeoutInterval = 15;
  return await r.loadJSON();
}

function tekst(w, inhoud, font, opties = {}) {
  const t = w.addText(inhoud);
  t.font = font;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.6;
  if (opties.kleur) t.textColor = opties.kleur;
  if (opties.dim) t.textOpacity = 0.7;
  return t;
}

// Tikkende timer vanaf de starttijd; iOS werkt die zelf bij, ook zonder nieuwe gegevens.
function timer(w, start, font, kleur) {
  const d = w.addDate(new Date(start));
  d.applyTimerStyle();
  d.font = font;
  d.lineLimit = 1;
  d.minimumScaleFactor = 0.5;
  if (kleur) d.textColor = kleur;
  return d;
}

function bouwWidget(s, familie) {
  const w = new ListWidget();
  w.url = APP;
  // Een hint voor iOS; het systeem bepaalt zelf wanneer de widget echt ververst.
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
  const fout = !s || s.fout;

  if (familie === 'accessoryInline') {
    if (fout) w.addText('Uren: geen gegevens');
    else w.addText(!s.loopt && s.ochtendvraag ? '⚠︎ Al aan het werk? Nog niet ingecheckt' : s.vraag ? `⚠︎ Nog aan het werk? Klok loopt sinds ${s.sinds}` : s.loopt ? `⏱ Klok loopt sinds ${s.sinds}` : `Uren: ${s.vandaag} vandaag`);
    return w;
  }

  if (familie === 'accessoryCircular') {
    w.addAccessoryWidgetBackground = true;
    if (fout) { tekst(w, '?', Font.boldSystemFont(16)).centerAlignText(); return w; }
    if (s.loopt) {
      tekst(w, '⏱', Font.systemFont(12)).centerAlignText();
      timer(w, s.start, Font.boldSystemFont(12)).centerAlignText();
    } else {
      tekst(w, 'uren', Font.systemFont(10), { dim: true }).centerAlignText();
      tekst(w, s.vandaag, Font.boldSystemFont(14)).centerAlignText();
    }
    return w;
  }

  if (familie === 'accessoryRectangular') {
    if (fout) {
      tekst(w, 'Uren', Font.boldSystemFont(13));
      tekst(w, (s && s.bericht) || 'Geen gegevens', Font.systemFont(12), { dim: true });
      return w;
    }
    if (!s.loopt && s.ochtendvraag) {
      tekst(w, '⚠︎ Al aan het werk?', Font.boldSystemFont(13));
      tekst(w, 'Nog niet ingecheckt · tik om te antwoorden', Font.systemFont(12), { dim: true });
      return w;
    }
    if (s.loopt) {
      tekst(w, s.vraag ? (s.sinds_eerder ? '⚠︎ Loopt nog sinds gisteren' : '⚠︎ Nog aan het werk?') : `⏱ Klok loopt · sinds ${s.sinds}`, Font.boldSystemFont(13));
      timer(w, s.start, Font.boldSystemFont(20));
      if (s.vraag) tekst(w, `sinds ${s.sinds} · tik om te antwoorden`, Font.systemFont(12), { dim: true });
      else if (s.project) tekst(w, s.project, Font.systemFont(12), { dim: true });
    } else {
      tekst(w, 'Uren · geen klok', Font.boldSystemFont(13));
      tekst(w, `Vandaag ${s.vandaag}`, Font.systemFont(16));
    }
    return w;
  }

  // Beginscherm (klein of groter)
  w.setPadding(14, 14, 14, 14);
  w.backgroundColor = fout ? Color.darkGray() : s.vraag ? new Color('#b25e09') : s.loopt ? new Color('#1a7f37') : new Color('#1e2127');
  const wit = Color.white();
  if (fout) {
    tekst(w, 'Uren', Font.boldSystemFont(16), { kleur: wit });
    w.addSpacer(6);
    tekst(w, (s && s.bericht) || 'Geen gegevens', Font.systemFont(13), { kleur: wit, dim: true }).lineLimit = 3;
    return w;
  }
  tekst(w, s.vraag ? 'Nog aan het werk?' : s.loopt ? 'Klok loopt' : 'Uren', Font.boldSystemFont(15), { kleur: wit });
  w.addSpacer();
  if (s.loopt) {
    timer(w, s.start, Font.boldSystemFont(28), wit);
    tekst(w, `sinds ${s.sinds}`, Font.systemFont(13), { kleur: wit, dim: true });
    if (s.project) tekst(w, s.project, Font.systemFont(12), { kleur: wit, dim: true });
  } else {
    tekst(w, s.vandaag, Font.boldSystemFont(28), { kleur: wit });
    tekst(w, 'vandaag gewerkt', Font.systemFont(13), { kleur: wit, dim: true });
  }
  return w;
}

async function hoofd() {
  let s;
  try {
    const token = await haalToken();
    s = token ? await haalStatus(token)
      : { fout: true, bericht: 'Open dit script één keer in Scriptable om het token in te stellen.' };
  } catch (e) {
    s = { fout: true, bericht: config.runsInWidget ? 'Geen verbinding' : String(e.message || e) };
  }
  const w = bouwWidget(s, config.widgetFamily);
  if (config.runsInWidget) {
    Script.setWidget(w);
  } else {
    // In de app: laat zien hoe de widget eruitziet.
    if (typeof w.presentAccessoryRectangular === 'function') {
      const v = bouwWidget(s, 'accessoryRectangular');
      await v.presentAccessoryRectangular();
    } else {
      await w.presentSmall();
    }
  }
  Script.complete();
}

await hoofd();
