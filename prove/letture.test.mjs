// A vuoto (niente di nuovo) i giri regolari non devono rileggere raccolte intere: la quota gratuita di Firestore e' di 50.000 letture al giorno.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { finto } from './finto-firestore.mjs';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'sa@p.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), project_id: 'proj' }) };
const ora = Date.parse('2026-11-09T11:00:00Z'), S = (v) => ({ stringValue: v });
const vuota = async (url) => {
  const j = url.includes('oauth2') ? { access_token: 't' } : { documents: [] };
  return { ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) };
};
async function giro(script, extra = {}, args = []) {
  const lette = [], { main } = await import(`../scripts/${script}.mjs`);
  await main(...args, Object.assign({ env, ora, fetch: finto(vuota, { lette }) }, extra));
  const intere = lette.filter((x) => x.startsWith('raccolta ')).map((x) => x.slice(9));
  console.log(script, args.join(' '), '->', lette.join(' | '));
  return intere;
}
assert.deepEqual(await giro('richieste-push'), []);
assert.deepEqual(await giro('bacheca-push'), []);
assert.deepEqual(await giro('calendario-push'), []);
assert.deepEqual(await giro('viabilita-push'), []);
assert.deepEqual(await giro('turni-push'), []);
assert.deepEqual(await giro('terremoti', { leggi: async () => [] }), []);
assert.deepEqual(await giro('scadenze-push', {}, ['guasti']), []);
// l'episodio di attenzione legge ancora le allerte CFD (pulite dopo 15 giorni) e i pochi episodi
assert.deepEqual(await giro('attenzione', { leggiIdro: async () => null }), ['allerte_cfd_veneto', 'episodi_attenzione']);
console.log('LETTURE OK');
