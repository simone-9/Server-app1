// Worker pc-media: foto e contenuti pubblici del sito (modulo «Sito web»), con accesso Firebase finto ma firmato davvero
import assert from 'node:assert/strict';
const worker = (await import('../pc-media/worker.js')).default;
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' }, b64 = b => Buffer.from(b).toString('base64url');
async function token(email) { const n = Math.floor(Date.now() / 1000), t = b64(JSON.stringify({ alg: 'RS256', kid: 'k1' })) + '.' + b64(JSON.stringify({ aud: 'prova', iss: 'https://securetoken.google.com/prova', sub: 'u', exp: n + 600, iat: n, email })); return t + '.' + b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(t))); }
const RUOLI = { 'soc@p.it': 'Operatore SOC', 'vol@p.it': 'Volontario', 'volsi@p.it': 'Volontario', 'capo@p.it': 'Caposquadra' };
const COL_PERMESSO = ['soc@p.it', 'volsi@p.it', 'admin@p.it'];   // quello che direbbero le regole Firestore
let doc = null, letture = 0, guasto = 0;
globalThis.fetch = async (u, o) => {
  u = String(u);
  if (u.includes('securetoken@system')) return { ok: true, json: async () => ({ keys: [jwk] }) };
  const m = u.match(/documents\/ruoli\/(.+)$/); if (m) { const r = RUOLI[decodeURIComponent(m[1])]; return { ok: !!r, json: async () => ({ fields: { role: { stringValue: r } } }) }; }
  if (u.endsWith('/documents/moduli_dati/sito/config/pubblicato')) { letture++; if (guasto) return { ok: false, status: guasto }; const e = JSON.parse(Buffer.from(o.headers.Authorization.split('.')[1], 'base64url')).email; if (!COL_PERMESSO.includes(e)) return { ok: false, status: 403 }; return doc ? { ok: true, status: 200, json: async () => ({ fields: { json: { stringValue: doc } } }) } : { ok: false, status: 404 }; }
  throw new Error('rete non prevista: ' + u);
};
const R2 = new Map(), env = { FIREBASE_PROJECT_ID: 'prova', ALLOWED_ORIGINS: 'https://app.prova', ADMIN_EMAILS: 'admin@p.it', MEDIA: { put: async (k, d, o) => { R2.set(k, { d, ...o, size: d.byteLength }); }, head: async k => R2.get(k) || null, get: async k => { const o = R2.get(k); return o ? { body: o.d, size: o.size, httpMetadata: o.httpMetadata } : null; }, delete: async k => { R2.delete(k); } } };
const chiama = async (metodo, p, email, tipo, corpo) => { const r = await worker.fetch(new Request('https://w.prova' + p, { method: metodo, headers: { Origin: 'https://app.prova', Authorization: 'Bearer ' + await token(email), ...(tipo ? { 'Content-Type': tipo } : {}) }, body: corpo }), env); return { s: r.status, j: await r.json().catch(() => null) }; };
const pubblico = (p) => worker.fetch(new Request('https://w.prova' + p), env);   // visitatore: nessun accesso, nessuna Origin
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);

assert.equal((await pubblico('/sito.json')).status, 404);
// foto: conta il permesso del modulo, non il ruolo
let x = await chiama('POST', '/media?ambito=sito', 'volsi@p.it', 'image/jpeg', JPG); assert.equal(x.s, 201); const k = x.j.k; assert.match(k, /^sito\/\d{4}\/[0-9a-f-]{36}\.jpg$/);
assert.equal((await chiama('POST', '/media?ambito=sito', 'vol@p.it', 'image/jpeg', JPG)).s, 403);
assert.equal((await chiama('POST', '/media?ambito=sito', 'capo@p.it', 'image/jpeg', JPG)).s, 403);
assert.equal((await chiama('POST', '/media?ambito=sito', 'nessuno@p.it', 'image/jpeg', JPG)).s, 403);
assert.equal((await chiama('POST', '/media?ambito=sito', 'soc@p.it', 'video/mp4', JPG)).s, 415);
assert.equal((await chiama('POST', '/media', 'volsi@p.it', 'image/jpeg', JPG)).s, 403, 'il permesso del sito non apre gli altri ambiti');
// lettura pubblica solo per l'ambito sito
let r = await pubblico('/' + k); assert.equal(r.status, 200); assert.equal(r.headers.get('Content-Type'), 'image/jpeg'); assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
x = await chiama('POST', '/media?ambito=interventi', 'soc@p.it', 'image/jpeg', JPG); assert.equal(x.s, 201);
assert.equal((await pubblico('/media/' + x.j.k)).status, 403); assert.equal((await pubblico('/' + x.j.k)).status, 403); assert.equal((await pubblico('/sito/../' + x.j.k)).status, 403); assert.equal((await pubblico('/sito/%2e%2e/' + x.j.k)).status, 403); assert.equal((await pubblico('/sito/x')).status, 404);
// pubblicazione
assert.equal((await chiama('POST', '/sito', 'soc@p.it')).s, 409, 'niente da pubblicare');
doc = JSON.stringify({ v: 1, aggiornatoIl: '2027-01-01T10:00:00Z', notizie: [{ titolo: 'Perché sì' }] });
assert.equal((await chiama('POST', '/sito', 'vol@p.it')).s, 403); assert.ok(!R2.has('sito/pubblicato.json'));
x = await chiama('POST', '/sito', 'soc@p.it'); assert.equal(x.s, 200); assert.equal(x.j.aggiornatoIl, '2027-01-01T10:00:00Z');
letture = 0; r = await pubblico('/sito.json'); assert.equal(r.status, 200); assert.equal((await r.json()).notizie[0].titolo, 'Perché sì'); assert.equal(letture, 0, 'una visita non legge Firestore');
guasto = 429; assert.equal((await chiama('POST', '/sito', 'soc@p.it')).s, 503); guasto = 0;
// eliminazione
assert.equal((await chiama('DELETE', '/media/' + k, 'vol@p.it')).s, 403); assert.equal((await chiama('DELETE', '/media/' + k, 'volsi@p.it')).s, 200); assert.equal((await pubblico('/' + k)).status, 404);
console.log('pc-media, sito: tutto ok');
