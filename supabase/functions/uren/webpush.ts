// Web Push zonder externe bibliotheek, alleen met WebCrypto (werkt in Deno en in Node).
// - Versleuteling volgens RFC 8291 (aes128gcm, RFC 8188)
// - Afzender-identificatie volgens RFC 8292 (VAPID, JWT met ES256)
// Getest tegen de referentiebibliotheek http_ece in test/webpush.test.js.

export type Abonnement = { endpoint: string; p256dh: string; auth: string };
export type VapidSleutels = { prive: JsonWebKey; publiek: string }; // publiek = base64url, 65 bytes

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function vanB64url(tekst: string): Uint8Array {
  const s = atob(tekst.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(tekst.length / 4) * 4, "="));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function samen(...delen: Uint8Array[]): Uint8Array {
  const uit = new Uint8Array(delen.reduce((n, d) => n + d.length, 0));
  let i = 0;
  for (const d of delen) { uit.set(d, i); i += d.length; }
  return uit;
}

async function hmac(sleutel: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", sleutel, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

// Nieuw sleutelpaar voor VAPID. De privésleutel blijft op de server.
export async function maakVapidSleutels(): Promise<VapidSleutels> {
  const paar = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const prive = await crypto.subtle.exportKey("jwk", paar.privateKey);
  const publiek = new Uint8Array(await crypto.subtle.exportKey("raw", paar.publicKey));
  return { prive, publiek: b64url(publiek) };
}

// Versleutelt de inhoud voor één abonnement (RFC 8291). zout en afzender zijn alleen voor tests.
export async function versleutel(inhoud: string, ab: Abonnement, test?: { zout: Uint8Array; afzender: CryptoKeyPair }) {
  const uaPubliek = vanB64url(ab.p256dh);
  const authGeheim = vanB64url(ab.auth);
  const afzender = test?.afzender ??
    await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPubliek = new Uint8Array(await crypto.subtle.exportKey("raw", afzender.publicKey));
  const uaSleutel = await crypto.subtle.importKey("raw", uaPubliek, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaSleutel }, afzender.privateKey, 256));

  const prkSleutel = await hmac(authGeheim, ecdh);
  const ikm = await hmac(prkSleutel, samen(enc.encode("WebPush: info\0"), uaPubliek, asPubliek, new Uint8Array([1])));
  const zout = test?.zout ?? crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(zout, ikm);
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);

  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const platte = samen(enc.encode(inhoud), new Uint8Array([2])); // 2 = laatste (enige) record
  const geheim = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, platte));

  const kop = new Uint8Array(21);
  kop.set(zout, 0);
  new DataView(kop.buffer).setUint32(16, 4096);
  kop[20] = asPubliek.length;
  return samen(kop, asPubliek, geheim);
}

// JWT voor VAPID; aud is de oorsprong van de push-dienst (bijv. https://web.push.apple.com).
export async function vapidKop(endpoint: string, sleutels: VapidSleutels, onderwerp: string, nu = Date.now()): Promise<string> {
  const json = (o: unknown) => b64url(enc.encode(JSON.stringify(o)));
  const ongetekend = `${json({ typ: "JWT", alg: "ES256" })}.${json({
    aud: new URL(endpoint).origin, exp: Math.floor(nu / 1000) + 12 * 3600, sub: onderwerp,
  })}`;
  const k = await crypto.subtle.importKey("jwk", sleutels.prive, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const handtekening = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k, enc.encode(ongetekend)));
  return `vapid t=${ongetekend}.${b64url(handtekening)}, k=${sleutels.publiek}`;
}

// Verstuurt één bericht. Geeft "weg" terug als het abonnement niet meer bestaat (404/410).
export async function stuurPush(ab: Abonnement, bericht: unknown, sleutels: VapidSleutels, onderwerp: string,
  f: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<"ok" | "weg"> {
  const res = await f(ab.endpoint, {
    method: "POST",
    headers: {
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
      Urgency: "high",
      Authorization: await vapidKop(ab.endpoint, sleutels, onderwerp),
    },
    body: await versleutel(JSON.stringify(bericht), ab),
  });
  if (res.status === 404 || res.status === 410) return "weg";
  if (!res.ok) throw new Error(`Push-dienst gaf status ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return "ok";
}
