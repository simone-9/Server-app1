import { finto } from './finto-firestore.mjs';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
const { componi, promemoria, main, oraItalia, quando, vede } = await import('../scripts/turni-push.mjs');
assert.equal(oraItalia(Date.parse('2027-01-02T11:05:00Z')), '2027-01-02T12:05'); assert.equal(oraItalia(Date.parse('2027-07-02T22:30:00Z')), '2027-07-03T00:30', 'ora legale');
assert.equal(quando({ da: '2027-01-02T20:00', a: '2027-01-03T08:00' }), 'sab 2 gen, 20:00-08:00'); assert.equal(quando({ da: '2027-01-02T20:00', a: '2027-01-09T20:00' }), 'da sab 2 gen ore 20:00 a sab 9 gen ore 20:00');
const t = (id, c) => ({ id, campi: Object.assign({ volId: 'v1', nome: 'Rossi Mario', se: 'Argini', ru: 'Autista', da: '2027-01-05T08:00', a: '2027-01-05T14:00', stato: 'attesa', pubblico: true, avviso: 'nuovo' }, c) }), ora = '2027-01-02T12:00';
let l = componi({ ora, turni: [t('a'), t('b', { da: '2027-01-06T08:00', a: '2027-01-06T14:00' }), t('c', { stato: 'conf' }), t('d', { da: '2027-01-01T08:00', a: '2027-01-01T14:00' })] });
assert.equal(l.length, 1, 'un solo messaggio; niente per chi ha gia\' confermato o per turni passati'); assert.equal(l[0].msg.titolo, '2 nuovi turni da confermare'); assert.equal(l[0].msg.url, './?apri=mod_turni&sez=io');
l = componi({ ora, turni: [t('a', { avviso: 'rifiuto', stato: 'no' })] }); assert.ok(l[0].sala); assert.match(l[0].msg.titolo, /Rossi Mario non può/);
const c = (o) => ({ id: 'k', campi: Object.assign({ daVol: 'v1', daNome: 'Rossi Mario', aVol: '', aNome: '', se: 'Argini', ru: 'Autista', da: '2027-01-05T08:00', a: '2027-01-05T14:00', stato: 'cerca', avviso: 'cerca' }, o) });
const pe = [['v1', ['Autista']], ['v2', ['Autista']], ['v3', ['Volontario']], ['v4', ['Autista'], false], ['v5', ['Autista']]].map(([id, ruoli, operativo = true]) => ({ id, campi: { ruoli, operativo } }));
l = componi({ ora, cambi: [c()], persone: pe, futuri: [t('z', { volId: 'v5', stato: 'assente' })] }); assert.deepEqual(l[0].vol, ['v2'], 'solo colleghi adatti, operativi e liberi');
l = componi({ ora, cambi: [c({ stato: 'si', avviso: 'si', aVol: 'v2', aNome: 'Bianchi Anna' })] }); assert.deepEqual(l.map(x => x.vol[0]), ['v1', 'v2']);
l = componi({ ora, cambi: [c({ stato: 'via', avviso: 'cerca' })], persone: pe }); assert.equal(l.length, 0, 'richiesta ritirata');
const p = (d, extra) => promemoria([t('a', Object.assign({ avviso: '', da: d }, extra))], ora, '2027-01-03T12:00', '2027-01-04T12:00');
assert.deepEqual(p('2027-01-04T08:00').segna, [['a', '48']]); assert.equal(p('2027-01-04T08:00', { prom: '48' }).out.length, 0); assert.equal(p('2027-01-03T08:00', { prom: '48' }).out.length, 1, 'solo la sala'); assert.equal(p('2027-01-03T08:00', { prom: '24' }).out.length, 0); assert.equal(p('2027-01-08T08:00').out.length, 0);
assert.ok(vede({ id: 'a@x', campi: { role: 'Volontario' } }, null)); assert.ok(!vede({ id: 'a@x', campi: { role: 'Volontario' } }, { ruoli: { Volontario: { mod_turni: 'nessuno' } } }));
// --- main con rete finta
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'sa@p.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), project_id: 'proj' }) };
const V = v => typeof v === 'boolean' ? { booleanValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(V) } } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, V(x)])) } } : { stringValue: v };
const fd = (nome, o) => ({ name: 'projects/proj/databases/(default)/documents/' + nome, fields: V(o).mapValue.fields });
let attivo = true, turni = [], cambi = [], fcmGiu = false; const sent = [], patch = [];
const rete = async (url, init = {}) => {
  const ok = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
  if (url.includes('oauth2')) return ok({ access_token: 't' });
  if (url.includes('fcm.googleapis')) { if (fcmGiu) throw new Error('rete'); const m = JSON.parse(init.body).message; sent.push([m.token, m.data.titolo]); return ok({}); }
  if (init.method === 'PATCH') { patch.push(url.split('/documents/')[1]); return ok({}); }
  if (url.includes('/impostazioni?')) return ok({ documents: [fd('impostazioni/moduli', { attivi: { turni: attivo } })] });
  if (url.includes('/turni/turni')) return ok({ documents: turni.map(x => fd('moduli_dati/turni/turni/' + x.id, x.campi)) });
  if (url.includes('/turni/cambi')) return ok({ documents: cambi.map(x => fd('moduli_dati/turni/cambi/' + x.id, x.campi)) });
  if (url.includes('/turni/persone')) return ok({ documents: pe.map(x => fd('moduli_dati/turni/persone/' + x.id, x.campi)) });
  if (url.includes('/ruoli')) return ok({ documents: [fd('ruoli/admin@x.it', { role: 'Admin' }), fd('ruoli/v1@x.it', { role: 'Volontario', volId: 'v1' }), fd('ruoli/v2@x.it', { role: 'Operatore', volId: 'v2' })] });
  if (url.includes('/push_dispositivi')) return ok({ documents: ['admin@x.it', 'v1@x.it', 'v2@x.it'].map(e => fd('push_dispositivi/' + e, { token: e, email: e })) });
  throw new Error('url non previsto ' + url);
};
const giro = (quandoIso) => { sent.length = patch.length = 0; return main({ env, fetch: finto(rete), ora: Date.parse(quandoIso) }); };
turni = [t('a'), t('b', { volId: 'v2', stato: 'no', avviso: 'rifiuto' })]; cambi = [c()];
await giro('2027-01-02T11:30:00Z'); assert.deepEqual(sent.map(x => x.join(': ')).sort(), ['admin@x.it: Rossi Mario non può fare il turno', 'v1@x.it: Nuovo turno da confermare', 'v2@x.it: Rossi Mario cerca il cambio']); assert.equal(patch.length, 3); assert.ok(patch.every(x => /fieldPaths=avviso/.test(x)));
await giro('2027-01-02T23:30:00Z'); assert.equal(sent.length + patch.length, 0, 'di notte aspetta il mattino');
await giro('2027-01-04T23:30:00Z'); assert.ok(sent.length >= 2, 'di notte manda se il turno inizia entro 12 ore');
turni = [t('a', { avviso: '' })]; cambi = []; await giro('2027-01-04T09:05:00Z'); assert.deepEqual(sent.map(x => x[0]).sort(), ['admin@x.it', 'v1@x.it']); assert.match(patch[0], /fieldPaths=prom/);
await giro('2027-01-04T09:35:00Z'); assert.equal(sent.length, 0, 'promemoria solo nel primo giro dell\'ora');
turni = [t('a')]; fcmGiu = true; let r = await giro('2027-01-02T11:30:00Z'); assert.equal(r.errori, 1); assert.equal(patch.length, 0, 'errore: si riprova'); process.exitCode = 0; fcmGiu = false;
attivo = false; r = await giro('2027-01-02T11:30:00Z'); assert.ok(r.spento); assert.equal(sent.length, 0); assert.ok((await main({ env: {}, fetch: finto(rete) })).saltato);
console.log('turni-push: ok');
