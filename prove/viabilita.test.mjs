import { finto } from './finto-firestore.mjs';
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
const { daTomtom, daWaze, trafficoWaze, unisci, riquadro, main } = await import('../scripts/viabilita-fonti.mjs');
const { costruisciFeed, coppie, fusoIso, main: mainFeed } = await import('../scripts/viabilita-waze-feed.mjs');
const conf = { lat: 45.515, lon: 11.865, raggioKm: 8, scadenzaOre: 6 }, ora = Date.parse('2026-11-14T12:00:00Z'), m = (min) => new Date(ora - min * 60000).toISOString();
// riquadro: minLon,minLat,maxLon,maxLat e area sotto il limite di TomTom
const bb = riquadro(45.515, 11.865, 8); assert.ok(bb[0] < 11.865 && bb[2] > 11.865 && bb[1] < 45.515 && bb[3] > 45.515);
// ---- TomTom
const tt = { incidents: [
  { geometry: { type: 'LineString', coordinates: [[11.86, 45.51], [11.861, 45.511]] }, properties: { id: 'a1', iconCategory: 8, magnitudeOfDelay: 4, events: [{ description: 'Chiusa', code: 401, iconCategory: 8 }], startTime: m(30), from: 'Via Roma', to: 'Via Po', roadNumbers: ['SP13'] } },
  { geometry: { type: 'Point', coordinates: [11.87, 45.52] }, properties: { id: 'a2', iconCategory: 11, magnitudeOfDelay: 2, events: [{ description: 'Allagamento' }] } },
  { geometry: { type: 'Point', coordinates: [11.87, 45.52] }, properties: { id: 'a3', iconCategory: 6 } },
  { geometry: { type: 'Point', coordinates: [12.5, 45.52] }, properties: { id: 'a4', iconCategory: 8 } },
  { geometry: { type: 'Point', coordinates: [11.87, 45.52] }, properties: { id: 'a5', iconCategory: 9 } }] };
let v = daTomtom(tt, conf); assert.deepEqual(v.map(x => x.id + ':' + x.tipo), ['tomtom_a1:chiusa', 'tomtom_a2:acqua'], 'traffico, lavori e fuori raggio ignorati');
assert.equal(v[0].polilinea, '45.510000 11.860000 45.511000 11.861000'); assert.equal(v[0].lat, 45.51); assert.equal(v[0].strada, 'Via Roma → Via Po'); assert.match(v[0].titolo, /Strada chiusa SP13/);
// ---- Waze
const wz = { alerts: [{ uuid: 'u1', type: 'ROAD_CLOSED', street: 'Via Dante', location: { x: 11.86, y: 45.51 }, pubMillis: ora - 600000 }, { uuid: 'u2', type: 'HAZARD', subtype: 'HAZARD_WEATHER_FLOOD', location: { x: 11.87, y: 45.52 } }, { uuid: 'u3', type: 'JAM', location: { x: 11.87, y: 45.52 } }, { uuid: 'u4', type: 'ACCIDENT', location: { x: 12.9, y: 45.5 } }, { type: 'HAZARD', location: { x: 11.87, y: 45.52 } }] };
let w = daWaze(wz, conf); assert.deepEqual(w.map(x => x.id + ':' + x.tipo), ['waze_u1:chiusa', 'waze_u2:acqua']); assert.equal(w[0].strada, 'Via Dante');
// ---- unisci: nuove, gia' presenti (stato intatto), scadenza
const es = [{ id: 'tomtom_a1', campi: { stato: 'confermata', fonte: 'tomtom', visto: m(100) } }, { id: 'tomtom_old', campi: { stato: 'proposta', fonte: 'tomtom', visto: m(400) } }, { id: 'tomtom_rec', campi: { stato: 'proposta', fonte: 'tomtom', visto: m(60) } }, { id: 'waze_x', campi: { stato: 'proposta', fonte: 'waze', visto: m(400) } }, { id: 'sq1', campi: { stato: 'proposta', fonte: 'squadra', ts: m(900) } }];
let sc = unisci(es, v, new Set(['tomtom']), ora, 6);
const per = Object.fromEntries(sc.map(s => [s.id, s.campi]));
assert.equal(per.tomtom_a1.stato, undefined, 'una segnalazione gia confermata non cambia stato'); assert.equal(per.tomtom_a1.visto, new Date(ora).toISOString());
assert.equal(per.tomtom_a2.stato, 'proposta'); assert.equal(per.tomtom_a2.inviaWaze, false); assert.equal(per.tomtom_a2.creatoDa, 'Fonte TomTom');
assert.equal(per.tomtom_old.stato, 'scaduta', 'proposta vecchia non piu vista: scade'); assert.equal(per.tomtom_rec, undefined, 'proposta recente non piu vista: resta');
assert.equal(per.waze_x, undefined, 'fonte non letta: non si scade');
// ---- confermate sparite dalla fonte: avviso nonPiuInFonte dopo 30 minuti, tolto se ricompaiono
{ const es2 = [{ id: 'tomtom_c1', campi: { stato: 'confermata', fonte: 'tomtom', visto: m(45) } }, { id: 'tomtom_c2', campi: { stato: 'confermata', fonte: 'tomtom', visto: m(10) } }, { id: 'tomtom_c3', campi: { stato: 'confermata', fonte: 'tomtom', visto: m(90), nonPiuInFonte: m(60) } }, { id: 'waze_c4', campi: { stato: 'confermata', fonte: 'waze', visto: m(90) } }, { id: 'tomtom_a2', campi: { stato: 'confermata', fonte: 'tomtom', visto: m(90), nonPiuInFonte: m(60) } }, { id: 'tomtom_r', campi: { stato: 'risolta', fonte: 'tomtom', visto: m(900) } }];
  const p2 = Object.fromEntries(unisci(es2, v, new Set(['tomtom']), ora, 6).map(s => [s.id, s.campi]));
  assert.equal(p2.tomtom_c1.nonPiuInFonte, new Date(ora).toISOString(), 'confermata sparita da 45 min: avviso'); assert.equal(p2.tomtom_c1.stato, undefined, 'lo stato non cambia');
  assert.equal(p2.tomtom_c2, undefined, 'sparita da 10 min: ancora niente'); assert.equal(p2.tomtom_c3, undefined, 'avviso gia scritto: non si riscrive');
  assert.equal(p2.waze_c4, undefined, 'fonte non letta: niente avviso'); assert.equal(p2.tomtom_r, undefined, 'risolte non toccate');
  assert.equal(p2.tomtom_a2.nonPiuInFonte, '', 'ricomparsa: avviso tolto'); } assert.equal(per.sq1, undefined, 'segnalazioni della squadra non scadono da sole');
// ---- feed CIFS
const S = (id, c) => ({ id, campi: Object.assign({ stato: 'confermata', tipo: 'chiusa', inviaWaze: true, fonte: 'manuale', strada: 'Via Roma', titolo: 'Sottopasso chiuso', polilinea: '45.510000 11.860000 45.511000 11.861000', confermataIl: m(20), ts: m(25) }, c) });
const f = costruisciFeed([S('ok1', {}), S('no-flag', { inviaWaze: false }), S('no-tratto', { polilinea: '' }), S('no-via', { strada: '' }), S('corto', { polilinea: '45.5100 11.8600 45.5100 11.8601' }), S('waze', { fonte: 'waze' }), S('proposta', { stato: 'proposta' }), S('acqua', { tipo: 'acqua' })], ora);
assert.deepEqual(f.feed.incidents.map(x => x.id), ['ok1']); assert.deepEqual(f.scartate.map(x => x[0]).sort(), ['corto', 'no-tratto', 'no-via']);
const i0 = f.feed.incidents[0]; assert.equal(i0.type, 'ROAD_CLOSED'); assert.equal(i0.polyline, '45.510000 11.860000 45.511000 11.861000'); assert.match(i0.starttime, /^2026-11-14T11:40:00\+00:00$/); assert.equal(i0.direction, 'BOTH_DIRECTIONS'); assert.ok(i0.description.length <= 40);
assert.equal(coppie('1 2 3'), null); assert.equal(fusoIso('x'), '');
// ---- rete finta: lettura, scrittura parziale (updateMask) e stato del modulo
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }); const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const env = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'proj', client_email: 'a@b.c', private_key: pem }), TOMTOM_API_KEY: 'SEGRETISSIMA', WAZE_FEED_URL: 'https://waze.example/feed' };
const S_ = (x) => ({ stringValue: x }), B_ = (x) => ({ booleanValue: x }), N_ = (x) => ({ doubleValue: x });
const rete = (attivo, cfg) => { const log = { patch: [], get: [] };
  const fetchF = async (url, init = {}) => {
    const ok = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
    if (url.includes('oauth2')) return ok({ access_token: 't' });
    if (url.startsWith('https://api.tomtom.com')) { log.get.push(url); return ok(tt); }
    if (url.startsWith('https://waze.example')) { log.get.push(url); return ok(wz); }
    if (init.method === 'PATCH') { log.patch.push({ url, body: JSON.parse(init.body) }); return ok({}); }
    if (url.includes('/documents/impostazioni')) return ok({ documents: attivo === null ? [] : [{ name: '.../impostazioni/moduli', fields: { attivi: { mapValue: { fields: { viabilita: B_(attivo) } } } } }] });
    if (url.includes('/moduli_dati/viabilita/config')) return ok({ documents: [{ name: '.../config/impostazioni', fields: Object.fromEntries(Object.entries(cfg).map(([k, x]) => [k, typeof x === 'boolean' ? B_(x) : typeof x === 'number' ? N_(x) : S_(x)])) }] });
    if (url.includes('/moduli_dati/viabilita/segnalazioni')) return ok({ documents: [{ name: '.../segnalazioni/tomtom_a1', fields: { stato: S_('confermata'), fonte: S_('tomtom'), visto: S_(m(100)) } }, { name: '.../segnalazioni/ok1', fields: { stato: S_('confermata'), tipo: S_('chiusa'), inviaWaze: B_(true), fonte: S_('manuale'), strada: S_('Via Roma'), titolo: S_('Sottopasso chiuso'), polilinea: S_('45.510000 11.860000 45.511000 11.861000'), confermataIl: S_(m(20)), ts: S_(m(25)) } }] });
    throw new Error('url non previsto ' + url); };
  return { fetchF, log }; };
let r = rete(false, { tomtom: true }); let out = await main({ env, fetch: finto(r.fetchF), ora }); assert.ok(out.spento); assert.equal(r.log.patch.length, 0, 'modulo spento: non scrive');
r = rete(null, {}); out = await main({ env, fetch: finto(r.fetchF), ora }); assert.ok(out.spento);
r = rete(true, { tomtom: true, wazeIn: true, lat: 45.515, lon: 11.865, raggioKm: 8, scadenzaOre: 6 }); out = await main({ env, fetch: finto(r.fetchF), ora });
assert.equal(out.viste, 4); assert.equal(r.log.get.length, 2); assert.ok(r.log.get[0].includes('bbox=') && r.log.get[0].includes('incidentDetails'));
const ids = r.log.patch.map(p => decodeURIComponent(p.url.split('?')[0].split('/').pop())).sort(); assert.deepEqual(ids, ['tomtom_a1', 'tomtom_a2', 'waze_u1', 'waze_u2']);
const pa1 = r.log.patch.find(p => p.url.includes('tomtom_a1')); assert.equal(pa1.url.split('?')[1], 'updateMask.fieldPaths=visto', 'sulle esistenti si scrive solo «visto»'); assert.deepEqual(Object.keys(pa1.body.fields), ['visto']);
const pa2 = r.log.patch.find(p => p.url.includes('tomtom_a2')); assert.equal(pa2.body.fields.stato.stringValue, 'proposta'); assert.ok(!('id' in pa2.body.fields));
r = rete(true, { tomtom: true }); const logSalvi = []; const orig = console.log; console.log = (x) => logSalvi.push(String(x)); out = await main({ env: Object.assign({}, env, { TOMTOM_API_KEY: '' }), fetch: finto(r.fetchF), ora }); console.log = orig; assert.equal(r.log.patch.length, 0); assert.ok(logSalvi.some(x => /manca il segreto TOMTOM_API_KEY/.test(x)));
// la chiave non compare nei messaggi di errore
const rotta = rete(true, { tomtom: true }); const f2 = async (u, i) => u.startsWith('https://api.tomtom.com') ? { ok: false, status: 500 } : rotta.fetchF(u, i); const salvi = []; console.log = (x) => salvi.push(String(x)); await main({ env, fetch: finto(f2), ora }); console.log = orig; process.exitCode = 0; assert.ok(!salvi.join('\n').includes('SEGRETISSIMA'));
// feed completo
const dir = mkdtempSync(tmpdir() + '/feed-'); r = rete(true, { wazeOut: true }); out = await mainFeed({ env: Object.assign({}, env, { FEED_OUT: dir + '/cifs.json' }), fetch: finto(r.fetchF), ora }); assert.equal(out.chiusure, 1); assert.equal(JSON.parse(readFileSync(dir + '/cifs.json', 'utf8')).incidents[0].id, 'ok1');
r = rete(true, { wazeOut: false }); out = await mainFeed({ env: Object.assign({}, env, { FEED_OUT: dir + '/x.json' }), fetch: finto(r.fetchF), ora }); assert.ok(out.spento, 'invio a Waze spento: nessun feed');

// ---- Waze sulla mappa (ingorghi e segnalazioni): feed finto nel formato dei feed Waze for Cities (prove/waze-feed-finto.json)
{
  const fw = JSON.parse(readFileSync(new URL('./waze-feed-finto.json', import.meta.url), 'utf8')), t = trafficoWaze(fw, conf), d = JSON.parse(t.dati);
  assert.equal(t.jam, 2, 'fuori raggio e livello 0 esclusi'); assert.deepEqual(d.j.map(x => x.i), ['j-0002', 'j-0001'], 'ordinati per gravita');
  assert.equal(d.j[0].l, 5); assert.equal(d.j[0].r, -1); assert.deepEqual(d.j[1].n[0], [45.512, 11.866], 'lat, lon'); assert.equal(d.j[1].v, 14); assert.equal(d.j[1].m, 420);
  assert.equal(t.avvisi, 3, 'JAM e fuori raggio esclusi'); assert.deepEqual(d.a.map(x => x.i).sort(), ['a-0001', 'a-0002', 'a-0005']); assert.equal(d.a.find(x => x.i === 'a-0002').d, 'Oggetto sulla carreggiata');
  const lungo = { jams: [{ level: 2, uuid: 'x', line: Array.from({ length: 200 }, (_, i) => ({ x: 11.86 + i * 1e-5, y: 45.51 })) }] }; assert.equal(trafficoWaze(lungo, conf).dati.length < 1500, true); assert.equal(JSON.parse(trafficoWaze(lungo, conf).dati).j[0].n.length, 40, 'linea sfoltita a 40 punti');
  assert.deepEqual(trafficoWaze({}, conf), { jam: 0, avvisi: 0, scartati: 0, dati: '{"j":[],"a":[]}' }, 'feed vuoto');
  // dal flusso completo: con la sola opzione «wazeMappa» si scrive un solo documento e nessuna segnalazione
  const wzSalvato = Object.assign({}, wz); Object.assign(wz, fw);
  r = rete(true, { wazeMappa: true, lat: 45.515, lon: 11.865, raggioKm: 8 }); out = await main({ env, fetch: finto(r.fetchF), ora }); Object.keys(wz).forEach(k => delete wz[k]); Object.assign(wz, wzSalvato);
  assert.equal(r.log.patch.length, 1); assert.match(r.log.patch[0].url, /config\/waze_traffico/); const f = r.log.patch[0].body.fields; assert.equal(f.nJam.integerValue, '2'); assert.equal(f.nAvvisi.integerValue, '3'); assert.equal(JSON.parse(f.dati.stringValue).j.length, 2);
  r = rete(true, { wazeMappa: false, wazeIn: false, tomtom: false }); out = await main({ env, fetch: finto(r.fetchF), ora }); assert.equal(r.log.patch.length, 0, 'spento: nessuna scrittura'); assert.equal(r.log.get.length, 0, 'spento: il feed non si legge');
}
console.log('VIABILITA OK');
