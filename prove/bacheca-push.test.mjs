import { finto } from './finto-firestore.mjs';
import assert from 'node:assert/strict';
const { compitiDaNotificare, daNotificare, daSollecitare, daSollecitarePartenza, hannoRisposto, SOLLECITO_DOPO_MS } = await import('../scripts/bacheca-push.mjs');
const ora = Date.parse('2026-11-09T18:00:00Z'), m = (min) => new Date(ora - min * 60000).toISOString(), oggi = '2026-11-09';
const A = (id, c) => ({ id, campi: Object.assign({ titolo: 'Avviso ' + id, testo: 't', creato: m(1) }, c) });
// notifiche nuove: invariato
let r = daNotificare([A('x')], { notificati: [] }, ora, oggi); assert.deepEqual(r.invia.map(a => a.id), ['x']);
// sollecito: solo chiamate già notificate, tra 30 e 120 minuti, una volta, non scadute
const avvisi = [A('c35', { chiamata: true, creato: m(35) }), A('c10', { chiamata: true, creato: m(10) }), A('c200', { chiamata: true, creato: m(200) }), A('n35', { creato: m(35) }), A('cs', { chiamata: true, creato: m(40), scade: '2026-11-08' }), A('cn', { chiamata: true, creato: m(50) })];
const notif = ['c35', 'c10', 'c200', 'n35', 'cs'];
assert.deepEqual(daSollecitare(avvisi, notif, { sollecitati: [] }, ora, oggi).map(a => a.id), ['c35'], 'solo c35 (cn non ancora notificata)');
assert.deepEqual(daSollecitare(avvisi, notif, { sollecitati: ['c35'] }, ora, oggi).map(a => a.id), [], 'gia sollecitata');
assert.equal(SOLLECITO_DOPO_MS, 30 * 60000);
// chi ha risposto
const risp = [{ id: 'c35__a@x.it', campi: { avvisoId: 'c35', utente: 'A@x.it', risposta: 'si' } }, { id: 'c35__b@x.it', campi: { avvisoId: 'c35', utente: 'b@x.it', risposta: 'no' } }, { id: 'c10__c@x.it', campi: { avvisoId: 'c10', utente: 'c@x.it', risposta: 'si' } }];
assert.deepEqual(hannoRisposto(risp, 'c35').sort(), ['a@x.it', 'b@x.it']);
// --- main con rete finta: la chiamata c35 è già notificata; risponde a@x.it, il creatore è cre@x.it
const { generateKeyPairSync } = await import('node:crypto');
const { main } = await import('../scripts/bacheca-push.mjs');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'sa@p.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), project_id: 'proj' }) };
const S = v => ({ stringValue: v }), B = v => ({ booleanValue: v }), ARR = l => ({ arrayValue: { values: l.map(S) } });
const sent = [], scritti = [];
const fetchF = async (url, init = {}) => {
  const ok = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
  if (url.includes('oauth2')) return ok({ access_token: 't' });
  if (url.includes('fcm.googleapis')) { sent.push(JSON.parse(init.body).message); return ok({}); }
  if (init.method === 'PATCH') { scritti.push(JSON.parse(init.body)); return ok({}); }
  if (url.includes('/bacheca_avvisi')) return ok({ documents: [{ name: '.../bacheca_avvisi/c35', fields: { titolo: S('Allagamento'), testo: S('Ritrovo in sede'), chiamata: B(true), urgente: B(true), creato: S(m(35)), creatoEmail: S('cre@x.it') } }] });
  if (url.includes('/impostazioni')) return ok({ documents: [{ name: '.../impostazioni/bacheca_push', fields: { notificati: ARR(['c35']) } }] });
  if (url.includes('/bacheca_risposte')) return ok({ documents: [{ name: '.../bacheca_risposte/c35__a', fields: { avvisoId: S('c35'), utente: S('a@x.it'), risposta: S('si') } }] });
  if (url.includes('/push_dispositivi')) return ok({ documents: ['a@x.it', 'b@x.it', 'cre@x.it', 'd@x.it'].map(e => ({ name: '.../push_dispositivi/' + e, fields: Object.assign({ token: S('tok-' + e), email: S(e) }, e === 'd@x.it' ? { nativo: B(true) } : {}) })) });
  throw new Error('url non previsto ' + url);
};
let out = await main({ env, fetch: finto(fetchF), ora, oggi });
assert.equal(out.solleciti, 1); assert.deepEqual(sent.map(x => x.token).sort(), ['tok-b@x.it', 'tok-d@x.it'], 'solo chi non ha risposto, escluso il creatore');
assert.match(sent[0].data.titolo, /NON HAI ANCORA RISPOSTO/); assert.equal(sent.find(x => x.token === 'tok-d@x.it').data.tipo, 'allarme', 'entro la prima ora suona la sveglia sull\'app Android');
assert.ok(JSON.stringify(scritti).includes('c35'), 'sollecito ricordato');
assert.equal(sent[0].data.url, './?apri=bacheca&avviso=c35', 'la notifica apre la bacheca su questo avviso');
// --- promemoria di partenza: «Ci sono» da 10 min a 3 h, senza stato né accreditamento, una volta
const R = (u, c) => ({ id: 'c35__' + u, campi: Object.assign({ avvisoId: 'c35', utente: u, risposta: 'si', ts: m(15) }, c) });
const rr = [R('a@x.it'), R('b@x.it', { ts: m(5) }), R('c@x.it', { stato: 'partito' }), R('d@x.it', { accreditato: true }), R('e@x.it', { risposta: 'no' }), R('f@x.it', { ts: m(250) }), R('g@x.it', { ts: undefined }), R('H@x.it')];
let pp = daSollecitarePartenza(avvisi, rr, { partenzaSollecitati: [] }, ora, oggi);
assert.deepEqual(pp.map(x => x.avviso.id), ['c35']); assert.deepEqual(pp[0].email.sort(), ['a@x.it', 'h@x.it'], 'solo chi non si è mosso, da 10 min a 3 h');
assert.deepEqual(daSollecitarePartenza(avvisi, rr, { partenzaSollecitati: ['c35__a@x.it', 'c35__h@x.it'] }, ora, oggi), [], 'una volta sola');
assert.deepEqual(daSollecitarePartenza([A('n', { creato: m(30) })], [R('a@x.it', { avvisoId: 'n' })], null, ora, oggi), [], 'solo per le chiamate');
// main con rete finta
sent.length = 0; scritti.length = 0;
const fetchP = async (url, init = {}) => {
  const ok = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
  if (url.includes('oauth2')) return ok({ access_token: 't' });
  if (url.includes('fcm.googleapis')) { sent.push(JSON.parse(init.body).message); return ok({}); }
  if (init.method === 'PATCH') { scritti.push(JSON.parse(init.body)); return ok({}); }
  if (url.includes('/bacheca_avvisi')) return ok({ documents: [{ name: '.../bacheca_avvisi/c35', fields: { titolo: S('Allagamento'), testo: S('x'), chiamata: B(true), urgente: B(true), creato: S(m(12)), creatoEmail: S('cre@x.it') } }] });
  if (url.includes('/impostazioni')) return ok({ documents: [{ name: '.../impostazioni/bacheca_push', fields: { notificati: ARR(['c35']), sollecitati: ARR([]) } }] });
  if (url.includes('/bacheca_risposte')) return ok({ documents: [
    { name: '.../bacheca_risposte/c35__a', fields: { avvisoId: S('c35'), utente: S('a@x.it'), risposta: S('si'), ts: S(m(11)) } },
    { name: '.../bacheca_risposte/c35__b', fields: { avvisoId: S('c35'), utente: S('b@x.it'), risposta: S('si'), ts: S(m(11)), stato: S('partito') } }] });
  if (url.includes('/push_dispositivi')) return ok({ documents: ['a@x.it', 'b@x.it'].map(e => ({ name: '.../push_dispositivi/' + e, fields: { token: S('tok-' + e), email: S(e) } })) });
  throw new Error('url non previsto ' + url);
};
out = await main({ env, fetch: finto(fetchP), ora, oggi });
assert.equal(out.promemoria, 1); assert.deepEqual(sent.map(x => x.token), ['tok-a@x.it'], 'solo a chi non è partito');
assert.match(sent[0].data.titolo, /PARTI VERSO LA SEDE/); assert.equal(sent[0].data.tipo, undefined, 'niente sveglia');
assert.ok(JSON.stringify(scritti).includes('c35__a@x.it'), 'promemoria ricordato');
// compiti dei verbali: primo avvio senza notifiche, poi solo i nuovi, solo all'assegnatario
const K = (id, c) => ({ id, campi: Object.assign({ descrizione: 'Portare le chiavi', assegnatoEmail: 'a@x.it', stato: 'aperto', creato: m(5) }, c) });
assert.deepEqual(compitiDaNotificare([K('k1')], null, ora), { invia: [], notificati: ['k1'], primo: true });
let rc = compitiDaNotificare([K('k1'), K('k2'), K('k3', { stato: 'fatto' }), K('k4', { assegnatoEmail: '' }), K('k5', { creato: m(3000) })], { compitiNotificati: ['k1'] }, ora);
assert.deepEqual(rc.invia.map(c => c.id), ['k2'], 'solo il compito nuovo, aperto e assegnato');
// main: il compito nuovo arriva solo all'assegnatario
{
  const inviati = [];
  const f2 = async (url, init = {}) => {
    const ok = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
    if (url.includes('oauth2')) return ok({ access_token: 't' });
    if (url.includes('fcm.googleapis')) { inviati.push(JSON.parse(init.body).message); return ok({}); }
    if (init.method === 'PATCH') return ok({});
    if (url.includes('/verbali_compiti')) return ok({ documents: [{ name: '.../verbali_compiti/v1__c1', fields: { descrizione: S('Portare le chiavi'), assegnatoEmail: S('a@x.it'), stato: S('aperto'), scadenza: S('2026-12-20'), creato: S(m(2)) } }] });
    if (url.includes('/impostazioni')) return ok({ documents: [{ name: '.../impostazioni/bacheca_push', fields: { notificati: ARR([]), sollecitati: ARR([]), compitiNotificati: ARR([]) } }] });
    if (url.includes('/push_dispositivi')) return ok({ documents: ['a@x.it', 'b@x.it'].map(e => ({ name: '.../push_dispositivi/' + e, fields: { token: S('tok-' + e), email: S(e) } })) });
    return ok({ documents: [] });
  };
  const o2 = await main({ env, fetch: finto(f2), ora, oggi });
  assert.equal(o2.compitiInviati, 1); assert.deepEqual(inviati.map(x => x.token), ['tok-a@x.it']);
  assert.match(inviati[0].data.titolo, /Nuovo compito/);
}
console.log('BACHECA PUSH OK');
