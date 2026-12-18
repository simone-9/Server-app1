import assert from 'node:assert/strict';
const { scadenzeVolontari, scadenzeRegole, scadenzeNuove, messaggioPersonale, messaggioRiepilogoVolontari } = await import('../scripts/scadenze-push.mjs');
const { corsiDaNotificare, messaggioCorso } = await import('../scripts/calendario-push.mjs');
const { pushAmmesso } = await import('../scripts/push.mjs');
const oggi = '2026-12-18';
const vol = [
  { id: 'v1', campi: { nome: 'Mario Rossi', email: 'Mario@x.it', stato: 'Attivo', idoneita: '2026-12-25', scadenze: [{ nome: 'Corso motosega', scad: '2027-06-01' }, { nome: 'Patente C', scad: '2026-12-10' }], abilitazioniEnti: [{ id: 'a1', titolo: 'Antincendio', scadenza: '2026-12-18' }] } },
  { id: 'v2', campi: { nome: 'Luca Bianchi', email: 'luca@x.it', stato: 'Sospeso', idoneita: '2026-12-19' } },
  { id: 'v3', campi: { nome: 'Anna Verdi', stato: 'Attivo', idoneita: '2026-12-30' } },
];
const fo = [
  { id: 'f1', campi: { titolo: 'Corso base', stato: 'svolta', data: '2025-12-20', validita: 12, partecipanti: [{ id: 'v1', nome: 'Mario Rossi' }, { id: 'zz' }, { id: 'v3', esterno: true }] } },
  { id: 'f0', campi: { titolo: 'Corso base', stato: 'svolta', data: '2024-12-20', validita: 12, partecipanti: [{ id: 'v1' }] } },
];
const el = scadenzeVolontari(vol, fo);
assert.ok(!el.some(x => x.vol === 'v2'), 'volontario non attivo escluso');
assert.equal(el.filter(x => x.vol === 'v1').length, 5, 'idoneita + 2 scadenze + abilitazione + attestato (solo il piu recente)');
assert.equal(el.find(x => x.cosa.startsWith('attestato')).data, '2026-12-20');
assert.equal(el.find(x => x.vol === 'v1').email, 'mario@x.it');
let r = scadenzeNuove(el, null, oggi); assert.ok(r.primo && r.nuove.length === 0, 'primo avvio senza annunci');
r = scadenzeNuove(el, { visti: r.visti }, oggi); assert.equal(r.nuove.length, 0, 'niente doppioni');
r = scadenzeNuove(el, { visti: [] }, oggi);
const mio = r.nuove.filter(x => x.vol === 'v1'); assert.ok(mio.length >= 3);
const mp = messaggioPersonale(mio, oggi); assert.ok(!/Rossi|Verdi/.test(mp.testo), 'il messaggio personale non nomina altri'); assert.match(mp.tag, /^scadenza-pers-/);
assert.match(messaggioRiepilogoVolontari(r.nuove, oggi).testo, /Mario Rossi|Anna Verdi/);
const rg = scadenzeRegole([{ id: 'r1', campi: { nome: 'Estintori', ogni: 6, unita: 'mesi', ultimoValore: '2026-06-20' } }, { id: 'r2', campi: { nome: 'Olio', ogni: 100, unita: 'ore', ultimoValore: '5' } }]);
assert.equal(rg.length, 1); assert.equal(rg[0].data, '2026-12-20');
// corsi in programma: 13:00 a Roma, tra 3 giorni e domani
const ora = Date.parse('2026-12-18T12:00:00Z');
const corsi = [{ id: 'c1', campi: { titolo: 'Corso AIB', stato: 'programmata', data: '2026-12-21', ora: '20:30', luogo: 'Sede' } }, { id: 'c2', campi: { titolo: 'Primo soccorso', stato: 'programmata', data: '2026-12-19' } }, { id: 'c3', campi: { titolo: 'Lontano', stato: 'programmata', data: '2027-01-30' } }, { id: 'c4', campi: { titolo: 'Svolto', stato: 'svolta', data: '2026-12-19' } }];
const isc = [{ campi: { corsoId: 'c1', volId: 'v1' } }, { campi: { corsoId: 'c1', volId: 'v3' } }, { campi: { corsoId: 'c2', volId: 'v1' } }];
let c = corsiDaNotificare(corsi, isc, vol, [], ora);
assert.deepEqual(c.out.map(x => x.id + ':' + x.giorni + ':' + x.dest.join(',')).sort(), ['c1:3:mario@x.it', 'c2:1:mario@x.it']);
c = corsiDaNotificare(corsi, isc, vol, ['c1|3', 'c2|1'], ora); assert.equal(c.out.length, 0, 'gia mandati');
assert.equal(corsiDaNotificare(corsi, isc, vol, [], Date.parse('2026-12-18T04:00:00Z')).out.length, 0, 'di notte niente');
assert.match(messaggioCorso({ id: 'c1', giorni: 3, c: corsi[0].campi }).titolo, /Tra 3 giorni corso/);
assert.equal(pushAmmesso({ scadenze: false }, 'scadenza-pers-2026-12-18'), false); assert.equal(pushAmmesso({}, 'corso-ric-c1-3'), true); assert.equal(pushAmmesso({ scadenze: false }, 'bacheca-x'), true);
console.log('ok promemoria-scadenze');
