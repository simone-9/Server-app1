// Prova di reset-password.mjs con un Firestore/Authentication finti.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { resetPassword } from '../scripts/reset-password.mjs';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const env = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'x@y.iam', private_key: privateKey, project_id: 'p' }) };
const S = (v) => ({ stringValue: v });
function mondo(req, ruoli = { 'coord@curtarolo.it': 'Coordinatore', 'mario@curtarolo.it': 'Volontario', 'admin@curtarolo.it': 'Admin' }) {
  const chiamate = [];
  const fetch = async (u, o = {}) => {
    chiamate.push({ u, m: o.method || 'GET', b: o.body });
    const J = (x, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => x, text: async () => JSON.stringify(x) });
    if (u.includes('oauth2')) return J({ access_token: 't' });
    if (u.includes('/reset_password/') && !o.method) return J({ fields: req });
    if (u.includes('/ruoli/')) { const e = decodeURIComponent(u.split('/ruoli/')[1]); return ruoli[e] ? J({ fields: { role: S(ruoli[e]) } }) : J({}, false); }
    if (u.includes('accounts:lookup')) return J({ users: [{ localId: 'uid1' }] });
    return J({});
  };
  return { fetch, chiamate };
}
const base = () => ({ stato: S('richiesta'), email: S('mario@curtarolo.it'), password: S('Temporanea1'), richiestoDa: S('coord@curtarolo.it'), creato: S(new Date().toISOString()) });
// 1. caso normale
{ const m = mondo(base()); await resetPassword('abcdef123', { env, fetch: m.fetch, conferma: 'si', log() {} });
  assert(m.chiamate.some(c => c.u.includes('accounts:update') && c.b.includes('Temporanea1')));
  assert(m.chiamate.some(c => c.u.includes('pwd_da_cambiare') && c.m === 'PATCH'));
  const e = m.chiamate.filter(c => c.u.includes('/reset_password/') && c.m === 'PATCH').pop(); assert(e.b.includes('fatto') && !e.b.includes('Temporanea1')); }
// 2. senza conferma
await assert.rejects(() => resetPassword('abcdef123', { env, fetch: mondo(base()).fetch, conferma: 'no' }), /conferma/);
// 3. il Coordinatore non tocca l'Admin
{ const r = base(); r.email = S('admin@curtarolo.it'); const m = mondo(r); await assert.rejects(() => resetPassword('abcdef123', { env, fetch: m.fetch, conferma: 'si' }), /Admin/); assert(!m.chiamate.some(c => c.u.includes('accounts:update'))); }
// 4. richiesta vecchia
{ const r = base(); r.creato = S(new Date(Date.now() - 3600e3).toISOString()); const m = mondo(r); await assert.rejects(() => resetPassword('abcdef123', { env, fetch: m.fetch, conferma: 'si' }), /scaduta/); assert(!m.chiamate.some(c => c.u.includes('accounts:update'))); }
// 5. chi chiede senza permesso e password corta
{ const r = base(); r.richiestoDa = S('mario@curtarolo.it'); await assert.rejects(() => resetPassword('abcdef123', { env, fetch: mondo(r).fetch, conferma: 'si' }), /permesso/); }
{ const r = base(); r.password = S('corta'); await assert.rejects(() => resetPassword('abcdef123', { env, fetch: mondo(r).fetch, conferma: 'si' }), /8 a 64/); }
console.log('reset-password: tutte le prove passano');
