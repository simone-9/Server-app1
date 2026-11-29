import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { eliminaUtente } from '../scripts/elimina-utente.mjs';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const env = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'x@y.iam', private_key: privateKey, project_id: 'p' }) };
const S = (v) => ({ stringValue: v });
function mondo(req, ruoli = { 'coord@curtarolo.it': 'Coordinatore', 'admin@curtarolo.it': 'Admin' }, utenteEsiste = true) {
  const chiamate = [];
  const fetch = async (u, o = {}) => {
    chiamate.push({ u, m: o.method || 'GET', b: o.body });
    const J = (x, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => x, text: async () => JSON.stringify(x) });
    if (u.includes('oauth2')) return J({ access_token: 't' });
    if (u.includes('/elimina_utente/') && !o.method) return J({ fields: req });
    if (u.includes('/ruoli/')) { const e = decodeURIComponent(u.split('/ruoli/')[1]); return ruoli[e] ? J({ fields: { role: S(ruoli[e]) } }) : J({}, false); }
    if (u.includes('accounts:lookup')) return J(utenteEsiste ? { users: [{ localId: 'uid1' }] } : {});
    return J({});
  };
  return { fetch, chiamate };
}
const base = () => ({ stato: S('richiesta'), email: S('mario@curtarolo.it'), richiestoDa: S('coord@curtarolo.it'), creato: S(new Date().toISOString()) });
{ const m = mondo(base()); await eliminaUtente('abcdef123', { env, fetch: m.fetch, conferma: 'si', log() {} }); assert(m.chiamate.some(c => c.u.includes('accounts:delete'))); }
await assert.rejects(() => eliminaUtente('abcdef123', { env, fetch: mondo(base()).fetch, conferma: 'no' }), /conferma/);
{ const r = base(); r.email = S('admin@curtarolo.it'); const m = mondo(r); await assert.rejects(() => eliminaUtente('abcdef123', { env, fetch: m.fetch, conferma: 'si' }), /Admin/); assert(!m.chiamate.some(c => c.u.includes('accounts:delete'))); }
{ const m = mondo(base(), { 'coord@curtarolo.it': 'Coordinatore', 'mario@curtarolo.it': 'Volontario' }); await assert.rejects(() => eliminaUtente('abcdef123', { env, fetch: m.fetch, conferma: 'si' }), /ancora un ruolo/); assert(!m.chiamate.some(c => c.u.includes('accounts:delete'))); }
{ const r = base(); r.richiestoDa = S('mario@curtarolo.it'); await assert.rejects(() => eliminaUtente('abcdef123', { env, fetch: mondo(r, { 'coord@curtarolo.it': 'Coordinatore' }).fetch, conferma: 'si' }), /permesso/); }
{ const r = base(); r.creato = S(new Date(Date.now() - 3600e3).toISOString()); await assert.rejects(() => eliminaUtente('abcdef123', { env, fetch: mondo(r).fetch, conferma: 'si' }), /scaduta/); }
{ const r = base(); r.richiestoDa = S('mario@curtarolo.it'); r.email = S('mario@curtarolo.it'); await assert.rejects(() => eliminaUtente('abcdef123', { env, fetch: mondo(r, { 'mario@curtarolo.it': 'Coordinatore' }).fetch, conferma: 'si' }), /proprio/); }
{ const m = mondo(base(), undefined, false); const x = await eliminaUtente('abcdef123', { env, fetch: m.fetch, conferma: 'si', log() {} }); assert(x.assente); }
console.log('elimina-utente: tutte le prove passano');
