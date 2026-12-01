import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as W from '../supabase/functions/uren/webpush.ts';

// Ontvanger nabootsen zoals een browser dat doet: eigen sleutelpaar en auth-geheim.
async function browser() {
  const paar = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publiek = new Uint8Array(await crypto.subtle.exportKey('raw', paar.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { paar, ab: { endpoint: 'https://web.push.apple.com/QGuQyavXutnMH', p256dh: W.b64url(publiek), auth: W.b64url(auth) } };
}

// http_ece is de referentiebibliotheek die ook door de npm-module web-push wordt gebruikt.
// Alleen beschikbaar als hij lokaal is geïnstalleerd (pad via HTTP_ECE); anders overslaan.
let ece = null;
try { ece = createRequire(import.meta.url)(process.env.HTTP_ECE || 'http_ece'); } catch { /* niet geïnstalleerd */ }

test('versleuteling is te ontsleutelen met de referentiebibliotheek', { skip: !ece && 'http_ece niet geïnstalleerd' }, async () => {
  const { paar, ab } = await browser();
  const lichaam = await W.versleutel('{"titel":"Klok loopt","tekst":"Sinds 08:31"}', ab);
  const jwk = await crypto.subtle.exportKey('jwk', paar.privateKey);
  const ecdh = (await import('node:crypto')).createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(W.vanB64url(jwk.d)));
  const platte = ece.decrypt(Buffer.from(lichaam), {
    version: 'aes128gcm', privateKey: ecdh, authSecret: Buffer.from(W.vanB64url(ab.auth)),
  });
  assert.equal(platte.toString(), '{"titel":"Klok loopt","tekst":"Sinds 08:31"}');
});

test('kop van het bericht: zout, recordgrootte 4096, afzendersleutel van 65 bytes', async () => {
  const { ab } = await browser();
  const lichaam = await W.versleutel('x', ab);
  assert.equal(new DataView(lichaam.buffer).getUint32(16), 4096);
  assert.equal(lichaam[20], 65);
  assert.equal(lichaam[21], 4); // ongecomprimeerde EC-punt
  assert.equal(lichaam.length, 21 + 65 + 1 + 1 + 16); // inhoud + scheidingsteken + GCM-tag
});

test('VAPID: geldige ES256-handtekening, juiste aud en publieke sleutel', async () => {
  const sleutels = await W.maakVapidSleutels();
  const kop = await W.vapidKop('https://web.push.apple.com/QGuQyavXutnMH', sleutels, 'https://basvanoort.github.io/uren/', Date.UTC(2026, 11, 1));
  const [, jwt, k] = kop.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, sleutels.publiek);
  const [h, c, s] = jwt.split('.');
  const claims = JSON.parse(new TextDecoder().decode(W.vanB64url(c)));
  assert.deepEqual(claims, { aud: 'https://web.push.apple.com', exp: Date.UTC(2026, 11, 1) / 1000 + 43200, sub: 'https://basvanoort.github.io/uren/' });
  const pub = await crypto.subtle.importKey('raw', W.vanB64url(sleutels.publiek), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, W.vanB64url(s), new TextEncoder().encode(`${h}.${c}`)));
});

test('stuurPush: kopteksten, en 410 betekent abonnement weg', async () => {
  const { ab } = await browser();
  const sleutels = await W.maakVapidSleutels();
  let gezien;
  const f = async (url, init) => { gezien = { url, init }; return new Response('', { status: 201 }); };
  assert.equal(await W.stuurPush(ab, { a: 1 }, sleutels, 'https://x.example/', f), 'ok');
  assert.equal(gezien.url, ab.endpoint);
  assert.equal(gezien.init.headers['Content-Encoding'], 'aes128gcm');
  assert.match(gezien.init.headers.Authorization, /^vapid t=.+, k=/);
  assert.equal(await W.stuurPush(ab, {}, sleutels, 'https://x.example/', async () => new Response('', { status: 410 })), 'weg');
  await assert.rejects(W.stuurPush(ab, {}, sleutels, 'https://x.example/', async () => new Response('BadJwtToken', { status: 403 })), /403: BadJwtToken/);
});
