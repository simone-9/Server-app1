import assert from 'node:assert/strict';
const T = await import('../scripts/terremoti.mjs');
const { configurazione, distanzaKm, fascia, leggiTestoIngv, elabora, messaggio, statoFonte, indirizzi, urlIngv, main } = T;
const ora = Date.parse('2026-12-14T10:00:00Z'), min = (m) => ora + m * 60000;
const cfg = configurazione({});
assert.equal(cfg.prova, true, 'senza impostazioni parte la PROVA'); assert.equal(cfg.raggioKm, 20); assert.equal(cfg.magMin, 2.5);
assert.deepEqual([configurazione({ raggioKm: '9999', magMin: 'x', magEpisodio: 1 }).raggioKm, configurazione({ magMin: 'x' }).magMin, configurazione({ magMin: 3, magEpisodio: 1 }).magEpisodio], [300, 2.5, 3], 'valori fuori scala corretti');
assert.equal(configurazione({ prova: false }).prova, false);
assert.ok(Math.abs(distanzaKm(45.4817, 11.85, 45.4817, 12.0) - 11.7) < 0.5);
assert.deepEqual([2.4, 2.5, 3.4, 3.5, 4.4, 4.5].map((m) => fascia(m, cfg)), [0, 1, 1, 2, 2, 3]);
// lettura testo INGV
const TXT = `#EventID|Time|Latitude|Longitude|Depth/Km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName|EventType
41000001|2026-12-14T09:55:10.100000|45.50|11.86|8.0|SURVEY-INGV||||ML|2.8|--|2 km N Curtarolo (PD)|earthquake
41000002|2026-12-14T09:50:00.000000|45.55|11.90|3.0|SURVEY-INGV||||ML|1.2|--|Padova|earthquake
41000003|2026-12-14T09:40:00.000000|45.49|11.85|1.0|SURVEY-INGV||||ML|2.9|--|cava|quarry blast
41000004|2026-12-14T09:30:00.000000|46.5|13.0|8.0|SURVEY-INGV||||ML|4.9|--|Friuli|earthquake`;
const feed = leggiTestoIngv(TXT);
assert.deepEqual(feed.map((x) => x.id), ['41000001', '41000002', '41000004'], 'esplosioni escluse');
assert.equal(feed[0].t, Date.parse('2026-12-14T09:55:10.100Z')); assert.equal(feed[0].profondita, 8);
assert.throws(() => leggiTestoIngv('#Foo|Bar\n1|2'), /non riconosciuto/);
assert.deepEqual(leggiTestoIngv(''), []);
// scossa fascia 1: avviso subito; secondo giro: niente doppione; la scritta non e' «annullato»
let r = elabora(feed, {}, cfg, ora);
assert.deepEqual(r.avvisi.map((a) => [a.e.id, a.tipo]), [['41000001', 'nuovo']], 'solo 2,8 entro 20 km; 1,2 sotto soglia; 4,9 lontano');
assert.equal(r.scritture.length, 2, 'si salvano gli eventi nel raggio anche sotto soglia (la lista) ma non quelli lontani');
const salva = (r0) => Object.fromEntries(r0.scritture.map((s) => [s.id, s.campi]));
let s1 = salva(r);
assert.equal(s1['41000001'].notificato, 1);
r = elabora(feed, s1, cfg, min(5)); assert.equal(r.avvisi.length, 0, 'stesso evento riletto: nessun doppione');
// aggiornamento: +0,3 niente, +0,6 si
const ritocca = (id, mag) => feed.map((x) => x.id === id ? Object.assign({}, x, { mag }) : x);
assert.equal(elabora(ritocca('41000001', 3.1), s1, cfg, min(10)).avvisi.length, 0);
r = elabora(ritocca('41000001', 3.4), s1, cfg, min(10)); assert.deepEqual(r.avvisi.map((a) => a.tipo), ['rialzo']);
// rivisto al ribasso sotto soglia
r = elabora(ritocca('41000001', 2.2), s1, cfg, min(10)); assert.deepEqual(r.avvisi.map((a) => a.tipo), ['ribasso']);
// cancellato dal catalogo
r = elabora(feed.slice(1), s1, cfg, min(10)); assert.deepEqual(r.avvisi.map((a) => [a.e.id, a.tipo]), [['41000001', 'cancellato']]);
assert.equal(elabora(feed.slice(1), s1, cfg, min(10), false).avvisi.length, 0, 'fonte non letta: niente cancellazioni');
const sA = Object.assign({}, s1, { 41000001: Object.assign({}, s1['41000001'], { annullato: true }) });
assert.equal(elabora(feed.slice(1), sA, cfg, min(10)).avvisi.length, 0, 'cancellazione una volta sola');
assert.equal(elabora(feed.slice(1), s1, cfg, ora + 30 * 3600000).avvisi.length, 0, 'evento vecchio uscito dalla finestra');
const sim = Object.assign({}, s1, { 41000001: Object.assign({}, s1['41000001'], { simulato: true }) });
assert.equal(elabora(feed.slice(1), sim, cfg, min(10)).avvisi.length, 0, 'le simulazioni non si toccano');
// fasce alte: aspetta il controllo successivo
const forte = [{ id: '9', t: ora - 60000, lat: 45.5, lon: 11.86, profondita: 10, mag: 4.7, magTipo: 'ML', luogo: 'Curtarolo' }];
r = elabora(forte, {}, cfg, ora); assert.equal(r.avvisi.length, 0, 'primo dato di una scossa forte: si aspetta');
let sf = salva(r); assert.ok(sf['9'].primaVista); assert.equal(sf['9'].notificato, undefined);
assert.equal(elabora(forte, sf, cfg, min(2)).avvisi.length, 0, 'dopo 2 minuti ancora no');
r = elabora(forte, sf, cfg, min(5)); assert.deepEqual(r.avvisi.map((a) => a.tipo), ['nuovo']); assert.equal(r.avvisi[0].e.fascia, 3);
// scossa che sparisce prima della conferma: nessun avviso
assert.equal(elabora([], sf, cfg, min(5)).avvisi.length, 0, 'mai avvisata, nessun avviso di cancellazione');
// messaggi
let m = messaggio(Object.assign({}, r.avvisi[0].e), 'nuovo', cfg);
assert.match(m.titolo, /^PROVA · Terremoto M 4,7 a 2 km da Curtarolo/); assert.match(m.testo, /emergenza e chiamata volontari \(decide una persona\)/); assert.equal(m.urgente, true);
m = messaggio(Object.assign({}, r.avvisi[0].e, { fascia: 1 }), 'nuovo', Object.assign({}, cfg, { prova: false })); assert.ok(!m.titolo.startsWith('PROVA')); assert.equal(m.urgente, false); assert.ok(!/emergenza/.test(m.testo));
assert.match(messaggio({ id: '1', t: ora, mag: 2.8, distanzaKm: 3, fascia: 1, notificato: 1 }, 'cancellato', cfg).testo, /Verifica su terremoti\.ingv\.it/);
// destinatari
const ruoli = [['a@x.it', 'Admin'], ['b@x.it', 'Coordinatore'], ['c@x.it', 'Operatore SOC'], ['d@x.it', 'Operatore']].map(([id, role]) => ({ id, campi: { role } }));
assert.deepEqual(indirizzi(cfg, ruoli), ['a@x.it'], 'prova senza email: solo Admin');
assert.deepEqual(indirizzi(Object.assign({}, cfg, { emailProva: 'Z@x.it; q@x.it' }), ruoli), ['z@x.it', 'q@x.it']);
assert.deepEqual(indirizzi(Object.assign({}, cfg, { prova: false }), ruoli), ['a@x.it', 'b@x.it']);
assert.deepEqual(indirizzi(Object.assign({}, cfg, { prova: false, soc: true }), ruoli), ['a@x.it', 'b@x.it', 'c@x.it']);
assert.deepEqual(indirizzi(Object.assign({}, cfg, { prova: false }), ruoli, 'admin'), ['a@x.it']);
// fonte ferma
let f = statoFonte(null, false, cfg, ora); assert.equal(f.avviso, null);
f = statoFonte(f.campi, false, cfg, min(10)); assert.equal(f.avviso, null);
f = statoFonte({ primoErrore: new Date(ora).toISOString() }, false, cfg, min(16)); assert.equal(f.avviso, 'ferma'); assert.equal(f.campi.avvisato, true);
assert.equal(statoFonte({ primoErrore: new Date(ora).toISOString(), avvisato: true }, false, cfg, min(60)).avviso, null, 'un solo avviso');
assert.equal(statoFonte({ avvisato: true, primoErrore: new Date(ora).toISOString() }, true, cfg, min(61)).avviso, 'ripristinata');
// indirizzo della richiesta
const u = new URL(urlIngv(cfg, ora)); assert.equal(u.hostname, 'webservices.ingv.it'); assert.equal(u.searchParams.get('format'), 'text'); assert.equal(u.searchParams.get('starttime'), '2026-12-13T10:00:00');
// main con rete finta
const { generateKeyPairSync } = await import('node:crypto');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'sa@p.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), project_id: 'proj' }) };
const S = (v) => ({ stringValue: v }), B = (v) => ({ booleanValue: v });
const sent = [], scritti = [];
const rete = (statoFonteDoc) => async (url, init = {}) => {
  const ok = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
  if (url.includes('oauth2')) return ok({ access_token: 't' });
  if (url.includes('fcm.googleapis')) { sent.push(JSON.parse(init.body).message); return ok({}); }
  if (init.method === 'PATCH') { scritti.push({ url, body: JSON.parse(init.body) }); return ok({}); }
  if (url.includes('moduli_dati/terremoti/config')) return ok({ documents: [{ name: '.../impostazioni', fields: { prova: B(true), emailProva: S('a@x.it') } }] });
  if (url.includes('moduli_dati/terremoti/eventi')) return ok({});
  if (url.includes('moduli_dati/terremoti/stato')) return ok(statoFonteDoc ? { documents: [{ name: '.../fonte', fields: statoFonteDoc }] } : {});
  if (url.includes('/ruoli')) return ok({ documents: ['a@x.it', 'b@x.it'].map((e, i) => ({ name: '.../ruoli/' + e, fields: { role: S(i ? 'Coordinatore' : 'Admin') } })) });
  if (url.includes('/push_dispositivi')) return ok({ documents: ['a@x.it', 'b@x.it'].map((e) => ({ name: '.../push_dispositivi/' + e, fields: { token: S('tok-' + e), email: S(e) } })) });
  throw new Error('url non previsto ' + url);
};
let out = await main({ env, fetch: rete(), ora, leggi: async () => feed });
assert.equal(out.avvisi, 1); assert.deepEqual(sent.map((x) => x.token), ['tok-a@x.it'], 'prova: solo a emailProva');
assert.match(sent[0].data.titolo, /^PROVA · Terremoto M 2,8/);
assert.ok(scritti.some((x) => x.url.includes('eventi/41000001') && x.body.fields.notificato.integerValue === '1'), 'evento salvato come avvisato');
assert.ok(scritti.some((x) => x.url.includes('stato/fonte')));
// fonte giu' da 20 minuti: avviso agli Admin
sent.length = 0; scritti.length = 0;
out = await main({ env, fetch: rete({ primoErrore: S(new Date(ora - 20 * 60000).toISOString()) }), ora, leggi: async () => { throw new Error('timeout'); } });
assert.equal(out.ok, false); assert.equal(sent.length, 1); assert.match(sent[0].data.titolo, /Monitor terremoti fermo/); assert.equal(sent[0].data.tag, 'terremoto-fonte-ferma');
// senza segreto: niente
assert.deepEqual(await main({ env: {} }), { saltato: true });
console.log('TERREMOTI OK');
