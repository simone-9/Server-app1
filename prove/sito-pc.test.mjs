// Worker sito-pc: archivio KV del sito, con accesso Firebase finto ma firmato davvero
import assert from 'node:assert/strict'; import { createHash } from 'node:crypto';
const worker = (await import('../sito-pc/worker.js')).default;
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' }, b64 = b => Buffer.from(b).toString('base64url');
async function token(email, exp = 600) { const n = Math.floor(Date.now() / 1000), t = b64(JSON.stringify({ alg: 'RS256', kid: 'k1' })) + '.' + b64(JSON.stringify({ aud: 'prova', iss: 'https://securetoken.google.com/prova', sub: 'u', exp: n + exp, iat: n - 900, email })); return t + '.' + b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(t))); }
let impronta = null, guasto = 0; const PERMESSO = ['soc@p.it', 'capo@p.it'];
globalThis.fetch = async (u, o) => { u = String(u); if (u.includes('securetoken@system')) return { ok: true, json: async () => ({ keys: [jwk] }) }; if (guasto) return { ok: false, status: guasto };
  const e = JSON.parse(Buffer.from(o.headers.Authorization.split('.')[1], 'base64url')).email; if (!PERMESSO.includes(e)) return { ok: false, status: 403 }; return impronta ? { ok: true, status: 200, json: async () => ({ fields: { impronta: { stringValue: impronta } } }) } : { ok: false, status: 404 }; };
const KV = new Map(), env = { FIREBASE_PROJECT_ID: 'prova', ALLOWED_ORIGINS: 'https://app.prova', SITO: { get: async k => KV.get(k) ?? null, put: async (k, v) => { KV.set(k, v); }, delete: async k => { KV.delete(k); } } };
const chiama = async (p, email, corpo, o = {}) => { const r = await worker.fetch(new Request('https://w.prova' + p, { method: 'POST', headers: { Origin: o.origine || 'https://app.prova', Authorization: 'Bearer ' + await token(email, o.exp) }, body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) }), env); return { s: r.status, j: await r.json().catch(() => null) }; };
const pubblico = p => worker.fetch(new Request('https://w.prova' + p), env), J = (n = 10) => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n)]).toString('base64'), sha = t => createHash('sha256').update(t).digest('hex');
assert.equal((await pubblico('/sito.json')).status, 404);
let x = await chiama('/foto', 'capo@p.it', { dati: J(), mini: J() }); assert.equal(x.s, 201); const k = x.j.k; let r = await pubblico(`/foto/${k}.jpg`); assert.equal(r.status, 200); assert.equal(r.headers.get('Content-Type'), 'image/jpeg'); assert.equal((await pubblico(`/mini/${k}.jpg`)).status, 200);
assert.equal((await chiama('/foto', 'vol@p.it', { dati: J(), mini: J() })).s, 403); assert.equal((await chiama('/foto', 'soc@p.it', { dati: J(), mini: J() }, { exp: -10 })).s, 401); assert.equal((await chiama('/foto', 'soc@p.it', { dati: J(), mini: J() }, { origine: 'https://altro.it' })).s, 403);
assert.equal((await chiama('/foto', 'soc@p.it', { dati: 'data:text/html;base64,PGI+', mini: J() })).s, 415); assert.equal((await chiama('/foto', 'soc@p.it', { dati: 'data:image/jpeg;base64,PGI+', mini: J() })).s, 415); assert.equal((await chiama('/foto', 'soc@p.it', { dati: J(1.6e6), mini: J() })).s, 415); assert.equal((await chiama('/foto', 'soc@p.it', '{')).s, 400);
const t = JSON.stringify({ sito: { aggiornatoIl: '1', notizie: [{ titolo: 'Perché' }] }, elimina: [k, '../sito.json'] });
assert.equal((await chiama('/pubblica', 'capo@p.it', t)).s, 409, 'senza impronta scritta da chi ha «scrivi» non si pubblica'); assert.ok(!KV.has('sito.json'));
impronta = sha(t); assert.equal((await chiama('/pubblica', 'capo@p.it', t.replace('Perché', 'Altro'))).s, 409, 'testo cambiato'); assert.equal((await chiama('/pubblica', 'vol@p.it', t)).s, 403);
assert.equal((await chiama('/pubblica', 'soc@p.it', t)).s, 200); assert.equal((await (await pubblico('/sito.json')).json()).notizie[0].titolo, 'Perché'); assert.equal((await pubblico(`/foto/${k}.jpg`)).status, 404); assert.ok(KV.has('sito.json'));
guasto = 429; assert.equal((await chiama('/pubblica', 'soc@p.it', t)).s, 503); guasto = 0; env.SITO.put = async () => { throw new Error('limite'); }; assert.equal((await chiama('/pubblica', 'soc@p.it', t)).s, 503);
for (const p of ['/', '/foto/x.jpg', '/foto/sito.json', '/foto/..%2fsito.json']) assert.equal((await pubblico(p)).status, 404);
console.log('sito-pc: tutto ok');
