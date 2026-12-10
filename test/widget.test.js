// Draait widget/uren-widget.js met nagebootste Scriptable-objecten, zodat typefouten en
// verkeerde aanroepen opvallen. Scriptable zelf kan hier niet draaien.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const bron = readFileSync(new URL('../widget/uren-widget.js', import.meta.url), 'utf8');

function scriptable({ familie, inWidget = true, status, token = 'uren_abc', alertWaarde = '' }) {
  const log = { teksten: [], timers: [], widget: null, verzoek: null, keychain: {}, getoond: null };
  if (token) log.keychain['uren-token'] = token;
  const element = (soort, inhoud) => {
    const el = { soort, inhoud, centerAlignText() { this.gecentreerd = true; }, applyTimerStyle() { this.timerstijl = true; } };
    (soort === 'datum' ? log.timers : log.teksten).push(el);
    return el;
  };
  class ListWidget {
    addText(t) { return element('tekst', t); }
    addDate(d) { return element('datum', d); }
    addSpacer() {}
    setPadding() {}
    async presentSmall() { log.getoond = 'klein'; }
    async presentAccessoryRectangular() { log.getoond = 'rechthoek'; }
  }
  class Request {
    constructor(url) { this.url = url; }
    async loadJSON() { log.verzoek = this; if (status instanceof Error) throw status; return status; }
  }
  class Alert {
    addSecureTextField() {} addAction() {} addCancelAction() {}
    async presentAlert() { return 0; }
    textFieldValue() { return alertWaarde; }
  }
  class Color { constructor(hex) { this.hex = hex; } static white() { return new Color('wit'); } static darkGray() { return new Color('grijs'); } }
  const Font = { boldSystemFont: (n) => `vet${n}`, systemFont: (n) => `gewoon${n}` };
  const omgeving = {
    ListWidget, Request, Alert, Color, Font,
    Keychain: { contains: (k) => k in log.keychain, get: (k) => log.keychain[k], set: (k, v) => { log.keychain[k] = v; } },
    config: { runsInWidget: inWidget, widgetFamily: familie },
    Script: { setWidget: (w) => { log.widget = w; }, complete() {} },
  };
  return { omgeving, log };
}

async function draai(opties) {
  const { omgeving, log } = scriptable(opties);
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction(...Object.keys(omgeving), bron)(...Object.values(omgeving));
  return log;
}

const loopt = { bericht: '', loopt: true, start: '2026-12-01T07:31:00Z', sinds: '08:31', project: 'acadon · start', vandaag_min: 95, vandaag: '1:35' };
const gestopt = { bericht: '', loopt: false, start: null, sinds: null, project: '', vandaag_min: 480, vandaag: '8:00' };

test('vergrendelscherm, rechthoek, klok loopt: tikkende timer vanaf de start', async () => {
  const log = await draai({ familie: 'accessoryRectangular', status: loopt });
  assert.ok(log.widget);
  assert.equal(log.timers.length, 1);
  assert.equal(log.timers[0].inhoud.toISOString(), '2026-12-01T07:31:00.000Z');
  assert.ok(log.timers[0].timerstijl);
  assert.deepEqual(log.teksten.map((t) => t.inhoud), ['⏱ Klok loopt · sinds 08:31', 'acadon · start']);
  assert.equal(log.verzoek.headers.Authorization, 'Bearer uren_abc');
  assert.equal(JSON.parse(log.verzoek.body).actie, 'status');
});

test('na 17:30 zonder antwoord: de widget stelt de vraag', async () => {
  const log = await draai({ familie: 'accessoryRectangular', status: { ...loopt, vraag: true } });
  assert.deepEqual(log.teksten.map((t) => t.inhoud), ['⚠︎ Nog aan het werk?', 'sinds 08:31 · tik om te antwoorden']);
  assert.equal(log.timers.length, 1);
  const klein = await draai({ familie: 'small', status: { ...loopt, vraag: true } });
  assert.equal(klein.widget.backgroundColor.hex, '#b25e09');
});

test('klok sinds gisteren: duidelijke waarschuwing in de widget', async () => {
  const log = await draai({ familie: 'accessoryRectangular', status: { ...loopt, vraag: true, sinds_eerder: true } });
  assert.equal(log.teksten[0].inhoud, '⚠︎ Loopt nog sinds gisteren');
});

test('ochtendvraag in de widget', async () => {
  const log = await draai({ familie: 'accessoryRectangular', status: { ...gestopt, ochtendvraag: true } });
  assert.deepEqual(log.teksten.map((t) => t.inhoud), ['⚠︎ Al aan het werk?', 'Nog niet ingecheckt · tik om te antwoorden']);
});

test('vergrendelscherm, rechthoek, geen klok', async () => {
  const log = await draai({ familie: 'accessoryRectangular', status: gestopt });
  assert.equal(log.timers.length, 0);
  assert.deepEqual(log.teksten.map((t) => t.inhoud), ['Uren · geen klok', 'Vandaag 8:00']);
});

test('vergrendelscherm, rond en inline', async () => {
  const rond = await draai({ familie: 'accessoryCircular', status: loopt });
  assert.equal(rond.widget.addAccessoryWidgetBackground, true);
  assert.equal(rond.timers.length, 1);
  const inline = await draai({ familie: 'accessoryInline', status: loopt });
  assert.deepEqual(inline.teksten.map((t) => t.inhoud), ['⏱ Klok loopt sinds 08:31']);
});

test('beginscherm: groene achtergrond als de klok loopt', async () => {
  const log = await draai({ familie: 'small', status: loopt });
  assert.equal(log.widget.backgroundColor.hex, '#1a7f37');
  assert.equal(log.timers.length, 1);
});

test('zonder token in een widget: uitleg in plaats van een verzoek', async () => {
  const log = await draai({ familie: 'accessoryRectangular', status: loopt, token: null });
  assert.equal(log.verzoek, null);
  assert.match(log.teksten[1].inhoud, /token in te stellen/);
});

test('in de app: token vragen, bewaren en voorbeeld tonen', async () => {
  const log = await draai({ familie: undefined, inWidget: false, status: loopt, token: null, alertWaarde: ' uren_nieuw ' });
  assert.equal(log.keychain['uren-token'], 'uren_nieuw');
  assert.equal(log.getoond, 'rechthoek');
});

test('geen verbinding: nette melding in de widget', async () => {
  const log = await draai({ familie: 'accessoryRectangular', status: new Error('offline') });
  assert.deepEqual(log.teksten.map((t) => t.inhoud), ['Uren', 'Geen verbinding']);
});
