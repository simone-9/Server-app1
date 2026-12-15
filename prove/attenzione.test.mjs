import assert from 'node:assert/strict';
const A = await import('../scripts/attenzione.mjs');
const { configurazione, velocitaSalita, anomalia, pioggia3h, allertaCfd, valuta, decidi, messaggio, tipiAccesi } = A;
const ora = Date.parse('2026-12-15T10:00:00Z'), MIN = 60000;
const cfg = configurazione({});
assert.equal(cfg.prova, true, 'senza impostazioni parte la PROVA'); assert.equal(cfg.indicatoriMin, 2); assert.equal(cfg.controlliApri, 3);
assert.deepEqual(configurazione({ guardia: 9, salitaCmH: 'x', cfdMin: 'blu', stazioni: '1, 2;3' }).stazioni, ['1', '2', '3']);
assert.equal(configurazione({ guardia: 9 }).guardia, 3); assert.equal(configurazione({ cfdMin: 'blu' }).cfdMin, 'GIALLA'); assert.equal(configurazione({ prova: false }).prova, false);

// serie sintetica: un punto ogni 10 minuti fino a «ora»
const ser = (fn, n = 19) => Array.from({ length: n }, (_, i) => { const t = ora - (n - 1 - i) * 10 * MIN; return [t, fn(i, n)]; });
// velocita' di salita
assert.equal(velocitaSalita(ser(() => 1)).cmh, 0);
assert.equal(Math.round(velocitaSalita(ser((i, n) => 1 + (i - (n - 1)) * 0.05 + 0.3 /*10 min = 5 cm => 30 cm/h*/)).cmh), 30);
assert.equal(velocitaSalita(ser(() => 1, 2)), null, 'pochi punti');
const picco = ser((i, n) => i < n - 3 ? 1 + i * 0.1 : 2.6 - (i - (n - 3)) * 0.1);
assert.equal(velocitaSalita(picco).scendeOra, true, 'dopo il picco non conta come salita');
// anomalie
assert.equal(anomalia(ser(() => 1)), null);
assert.match(anomalia(ser((i) => i === 10 ? 5 : 1)), /salto/); assert.match(anomalia(ser(() => 25)), /impossibile/); assert.match(anomalia(ser(() => -4)), /impossibile/);

// idro.json finto
const idro = (ov = {}) => ({ v: 1, aggiornato: new Date(ora - 2 * MIN).toISOString(),
  st: {
    '300005751': { nome: 'Barzizza', g: [2.3, 2.8, 3.2], dati: ov.barz || ser(() => 0.6) },
    '300005777': { nome: 'Limena', g: [3, 3.8, 4.7], dati: ov.lim || ser(() => 0.2) },
    '300006028': { nome: 'Enego', g: [null, null, null], dati: ov.eneg || ser(() => 0.3) },
    '300005949': { nome: 'Grigno', g: [null, null, null], dati: ov.grig || ser(() => 0.2) } },
  pl: { p1: { nome: 'Castelfranco', dati: ov.pl || [[ora - 180 * MIN, 0], [ora - 150 * MIN, 0], [ora - 30 * MIN, 0], [ora, 0]] } }, os: { pioggia: ov.osp || {} } });
const cfdDoc = (livello, data = '15/12/2026', ts = '2026-12-15T08:00:00Z') => ({ id: 'x' + livello + data, campi: { fonte: 'JSON', livello, data, timestamp: ts, rischi: {} } });
const tutto = (v) => tipiAccesi(v);

// quiete: nessun indicatore, fonti ok
let v = valuta(idro(), [cfdDoc('VERDE')], cfg, ora);
assert.deepEqual(tutto(v), []); assert.ok(v.fonti.idro.ok && v.fonti.cfd.ok && v.fonti.pioggia.ok);
// ogni indicatore da solo
v = valuta(idro(), [cfdDoc('GIALLA')], cfg, ora); assert.deepEqual(tutto(v), ['cfd']);
v = valuta(idro(), [cfdDoc('GIALLA', '16/12/2026')], cfg, ora); assert.deepEqual(tutto(v), ['cfd'], 'allerta di domani conta');
v = valuta(idro(), [cfdDoc('ARANCIONE', '20/12/2026')], cfg, ora); assert.deepEqual(tutto(v), [], 'dopodomani no');
v = valuta(idro({ barz: ser(() => 2.4) }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), ['livello']);
const sale = ser((i, n) => 1.0 + i * 0.05);   // 30 cm/h, parte da 1,0 m
v = valuta(idro({ barz: sale }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), ['salita']);
const saleBassa = ser((i, n) => 0.2 + i * 0.03);   // 18 cm/h ma sotto 1 m: rilascio centrale
v = valuta(idro({ barz: saleBassa }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), [], 'sotto il livello minimo non conta');
v = valuta(idro({ pl: [[ora - 170 * MIN, 0], [ora - 100 * MIN, 8], [ora, 20]] }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), ['pioggia']);
v = valuta(idro({ pl: [[ora - 400 * MIN, 0], [ora - 300 * MIN, 30], [ora - 100 * MIN, 31], [ora, 31]] }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), [], 'la pioggia di ieri non conta');
v = valuta(idro({ pl: [[ora - 170 * MIN, 25], [ora - 100 * MIN, 25], [ora - 50 * MIN, 2], [ora, 4]] }), [cfdDoc('VERDE')], cfg, ora);
assert.equal(pioggia3h(idro({ pl: [[ora - 170 * MIN, 25], [ora - 100 * MIN, 25], [ora - 50 * MIN, 2], [ora, 4]] }), ora)[0].mm, 4, 'dopo mezzanotte la cumulata riparte da zero');
const os = { 5: { nome: 'Foza', dati: [[ora - 120 * MIN, 5], [ora - 60 * MIN, 6], [ora - 10 * MIN, 5]] } };
v = valuta(idro({ osp: os }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), ['pioggia'], '16 mm in 3 ore dall\'Osservatorio');
// due stazioni sulla stessa causa = un solo tipo
v = valuta(idro({ barz: sale, lim: sale }), [cfdDoc('VERDE')], cfg, ora); assert.equal(tutto(v).length, 1, 'salita su due stazioni conta una volta');
// isteresi: livello acceso resta acceso 3 cm sotto la Guardia
let vv = valuta(idro({ barz: ser(() => 2.27) }), [cfdDoc('VERDE')], cfg, ora, {}); assert.deepEqual(tutto(vv), []);
vv = valuta(idro({ barz: ser(() => 2.27) }), [cfdDoc('VERDE')], cfg, ora, { acc: { 'livello:300005751': true } }); assert.deepEqual(tutto(vv), ['livello']);
vv = valuta(idro({ barz: ser(() => 2.2) }), [cfdDoc('VERDE')], cfg, ora, { acc: { 'livello:300005751': true } }); assert.deepEqual(tutto(vv), []);
// fonti ferme o sospette non contano
const vecchia = ser(() => 2.4).map(([t, x]) => [t - 5 * 3600000, x]);
v = valuta(idro({ barz: vecchia }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), [], 'stazione ferma non accende'); assert.equal(v.fonti['st:300005751'].ok, false); assert.match(v.fonti['st:300005751'].riga, /nessun dato nuovo/);
v = valuta(idro({ barz: ser((i) => i === 17 ? 9 : 2.4) }), [cfdDoc('VERDE')], cfg, ora); assert.deepEqual(tutto(v), [], 'dato sospetto non accende'); assert.match(v.fonti['st:300005751'].riga, /sospetto/);
v = valuta(idro(), [cfdDoc('GIALLA', '15/12/2026', '2026-12-01T08:00:00Z')], cfg, ora); assert.deepEqual(tutto(v), [], 'CFD vecchia di giorni non conta'); assert.equal(v.fonti.cfd.ok, false);
v = valuta(null, [], cfg, ora); assert.equal(v.fonti.idro.ok, false);
assert.equal(valuta(Object.assign(idro(), { aggiornato: new Date(ora - 3 * 3600000).toISOString() }), [cfdDoc('VERDE')], cfg, ora).fonti.idro.ok, false);

// ---- decisioni ----
const due = () => valuta(idro({ barz: ser(() => 2.4) }), [cfdDoc('GIALLA')], cfg, ora);   // livello + cfd
const zero = () => valuta(idro(), [cfdDoc('VERDE')], cfg, ora);
const tre = () => valuta(idro({ barz: sale.map(([t, x]) => [t, x + 1.4]) }), [cfdDoc('GIALLA')], cfg, ora);   // livello + salita + cfd
assert.equal(tutto(due()).length, 2); assert.equal(tutto(tre()).length, 3);
const salva = (r, prec) => ({ stato: r.stato, episodi: Object.assign({}, prec, Object.fromEntries(r.episodi.map((e) => [e.id, Object.assign({}, (prec || {})[e.id], e.campi)]))) });
let r = decidi(due(), {}, {}, cfg, ora); assert.equal(r.stato.consecutiviSu, 1); assert.equal(r.avvisi.length, 0, 'primo controllo: niente avviso');
let S = salva(r, {});
r = decidi(due(), S.stato, S.episodi, cfg, ora + 10 * MIN); assert.equal(r.stato.consecutiviSu, 2); assert.equal(r.avvisi.length, 0); S = salva(r, S.episodi);
r = decidi(due(), S.stato, S.episodi, cfg, ora + 20 * MIN); assert.deepEqual(r.avvisi.map((a) => [a.tipo, a.chi]), [['apertura', 'sala']], 'al terzo controllo si apre'); assert.equal(r.episodi[0].campi.stato, 'aperto'); assert.equal(r.episodi[0].campi.prova, true);
S = salva(r, S.episodi); const id1 = r.stato.episodioAperto; assert.ok(id1 && /^att-/.test(id1));
r = decidi(due(), S.stato, S.episodi, cfg, ora + 30 * MIN); assert.equal(r.avvisi.length, 0, 'nessun doppione'); S = salva(r, S.episodi);
// un indicatore solo non apre mai
let u = decidi(valuta(idro({ barz: ser(() => 2.4) }), [cfdDoc('VERDE')], cfg, ora), {}, {}, cfg, ora); assert.equal(u.stato.consecutiviSu, 0);
// una lettura che si interrompe azzera la serie
r = decidi(due(), {}, {}, cfg, ora); S = salva(r, {}); r = decidi(due(), S.stato, S.episodi, cfg, ora + 10 * MIN); S = salva(r, S.episodi);
r = decidi(zero(), S.stato, S.episodi, cfg, ora + 20 * MIN); assert.equal(r.stato.consecutiviSu, 0, 'serie interrotta'); 
// aggravamento: una volta sola
S = salva(decidi(due(), { ...S.stato, consecutiviSu: 2 }, {}, cfg, ora + 30 * MIN), {}); assert.ok(S.stato.episodioAperto);
r = decidi(tre(), S.stato, S.episodi, cfg, ora + 40 * MIN); assert.deepEqual(r.avvisi.map((a) => a.tipo), ['aggravamento']); assert.equal(messaggio('aggravamento', { id: 'a', tipi: ['a', 'b', 'c'], riassunto: ['x'] }, cfg).urgente, true); S = salva(r, S.episodi);
r = decidi(tre(), S.stato, S.episodi, cfg, ora + 50 * MIN); assert.equal(r.avvisi.length, 0, 'aggravamento non ripetuto'); S = salva(r, S.episodi);
// rientro dopo controlliChiudi controlli sotto soglia, non prima
for (let i = 1; i < cfg.controlliChiudi; i++) { r = decidi(zero(), S.stato, S.episodi, cfg, ora + (60 + i * 10) * MIN); assert.equal(r.avvisi.length, 0); assert.equal(r.stato.consecutiviGiu, i); S = salva(r, S.episodi); }
r = decidi(due(), S.stato, S.episodi, cfg, ora + 130 * MIN); assert.equal(r.stato.consecutiviGiu, 0, 'basta una ripresa per azzerare'); S = salva(r, S.episodi);
for (let i = 1; i <= cfg.controlliChiudi; i++) { r = decidi(zero(), S.stato, S.episodi, cfg, ora + (140 + i * 10) * MIN); S = salva(r, S.episodi); }
assert.equal(S.stato.episodioAperto, null); const ep = Object.values(S.episodi)[0]; assert.equal(ep.stato, 'rientrato'); assert.ok(ep.fine);
// fonti non affidabili: i contatori si fermano e non si chiude
const guasto = valuta(Object.assign(idro(), { aggiornato: new Date(ora - 5 * 3600000).toISOString() }), [cfdDoc('VERDE')], cfg, ora);
S = salva(decidi(due(), { consecutiviSu: 2 }, {}, cfg, ora), {}); assert.ok(S.stato.episodioAperto);
let g = S.stato; for (let i = 0; i < 10; i++) { r = decidi(guasto, g, S.episodi, cfg, ora + (i + 1) * 10 * MIN); g = r.stato; assert.equal(r.stato.episodioAperto, S.stato.episodioAperto, 'senza dati non si chiude'); }
assert.equal(r.stato.bloccato, true);
let b = decidi(guasto, { consecutiviSu: 2 }, {}, cfg, ora); assert.equal(b.stato.consecutiviSu, 2, 'contatore fermo, non si apre');
// avviso fonte: al secondo controllo, solo Admin, una volta; poi ripristino
let f1s = decidi(guasto, {}, {}, cfg, ora); assert.equal(f1s.avvisi.length, 0);
let f2s = decidi(guasto, f1s.stato, {}, cfg, ora + 10 * MIN); assert.deepEqual(f2s.avvisi.filter((a) => a.tipo === 'fonte').map((a) => a.chi), ['admin']);
let f3s = decidi(guasto, f2s.stato, {}, cfg, ora + 20 * MIN); assert.equal(f3s.avvisi.length, 0, 'avviso non ripetuto');
let f4s = decidi(zero(), f3s.stato, {}, cfg, ora + 30 * MIN); assert.ok(f4s.avvisi.some((a) => a.tipo === 'ripristino' && a.chi === 'admin'));
// chiusura manuale: pausa con 2 indicatori, ma 3 riaprono
const chiuso = { x1: { id: 'x1', stato: 'chiuso', chiusoTs: new Date(ora - 60 * MIN).toISOString() } };
r = decidi(due(), { consecutiviSu: 5 }, chiuso, cfg, ora); assert.equal(r.stato.consecutiviSu, 0, 'in pausa dopo chiusura manuale');
r = decidi(tre(), { consecutiviSu: 2 }, chiuso, cfg, ora); assert.equal(r.avvisi[0].tipo, 'apertura', 'con 3 indicatori la pausa non vale');
const vecchioChiuso = { x1: { id: 'x1', stato: 'chiuso', chiusoTs: new Date(ora - 5 * 3600000).toISOString() } };
r = decidi(due(), { consecutiviSu: 2 }, vecchioChiuso, cfg, ora); assert.equal(r.avvisi[0].tipo, 'apertura', 'pausa finita');
// chiusura manuale mentre e' aperto
r = decidi(due(), { ...S.stato }, { [S.stato.episodioAperto]: { ...Object.values(S.episodi)[0], stato: 'chiuso' } }, cfg, ora); assert.equal(r.stato.episodioAperto, null);
// messaggi: testo breve, PROVA, mai «emergenza» dichiarata
const m = messaggio('apertura', { id: 'a', tipi: ['cfd', 'livello'], riassunto: ['Allerta CFD gialla oggi', 'Barzizza: 2,4 m'] }, cfg);
assert.match(m.titolo, /^PROVA · Episodio di attenzione/); assert.ok(m.testo.length <= 200 && m.titolo.length <= 80); assert.match(m.testo, /Non è un'emergenza/); assert.equal(m.urgente, false);
assert.doesNotMatch(messaggio('apertura', { id: 'a', tipi: ['a', 'b'], riassunto: [] }, { ...cfg, prova: false }).titolo, /PROVA/);
console.log('attenzione.test: tutto ok');
