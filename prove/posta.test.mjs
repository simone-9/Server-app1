import assert from 'node:assert/strict';
const { inviaMail, postaAttiva, indirizzoReale, spiegaErrore } = await import('../scripts/posta.mjs');
const { costruisciRiepilogo, creaExcel } = await import('../scripts/riepilogo-mensile.mjs');
const { rimandaConGmail } = await import('../scripts/verifica-email.mjs');
assert.equal(postaAttiva({}), false); assert.equal(await inviaMail({}, { a: 'a@b.it', oggetto: 'x', testo: 'y' }), false, 'senza segreti non invia');
assert.ok(!indirizzoReale('mario@curtarolo.it') && !indirizzoReale('mario') && indirizzoReale('mario@gmail.com'));
for (const f of ['bdg-eb1014c6f85a12b92d653bdd@badge.curtarolo.it', 'x@badge.curtarolo.it', 'x@PC-gruppi.it', 'bdg-1@gmail.com']) assert.ok(!indirizzoReale(f), f);
assert.ok(indirizzoReale('chiumenti.paolo@gmail.com') && indirizzoReale('x@curtarolo.com'));
const sent = []; const tr = { sendMail: async m => sent.push(m) };
const env = { SMTP_USER: 'gruppo@gmail.com', SMTP_PASSWORD: 'x' };
assert.equal(await inviaMail(env, { a: ['a@b.it', 'x@curtarolo.it'], oggetto: 'Og\ngetto', testo: 'Ciao <b>', link: 'https://x.it/?a=1&b=2' }, tr), true);
assert.equal(sent[0].to, 'a@b.it'); assert.equal(sent[0].subject, 'Og getto'); assert.match(sent[0].from, /<gruppo@gmail.com>/);
assert.ok(sent[0].html.includes('&lt;b&gt;') && sent[0].html.includes('a=1&amp;b=2') && sent[0].text.includes('a=1&b=2'));
await assert.rejects(inviaMail(env, { a: 'x@curtarolo.it', oggetto: 'x', testo: 'y' }, tr));
assert.match(spiegaErrore({ code: 'EAUTH' }), /password per app/);
const oggi = '2026-12-19';
const r = costruisciRiepilogo({
  materiali: [{ id: 'm1', campi: { nome: 'Estintore', scadenza: '2026-12-30' } }, { id: 'm3', campi: { codice: 'IMB1', nome: 'Imbrago', ispezioneObbl: true, ispezioneMesi: 12, ultimaIspezione: '2025-12-20' } }, { id: 'm4', campi: { nome: 'Corda', ispezioneObbl: true, ispezioneMesi: 6, dataAcquisto: '2026-06-01' } }, { id: 'm5', campi: { nome: 'Casco', ispezioneObbl: false, ispezioneMesi: 12 } }, { id: 'm2', campi: { nome: 'Lontano', scadenza: '2027-06-01' } }],
  veicoli: [{ id: 'v1', campi: { targa: 'AB123CD', modello: 'Doblo', tipologia: 'Autocarro', revisione: '2026-12-10', viaggi: [{ ora: '2026-11-07T09:00:00.000Z', autista: 'Pagetta Nicola', titolo: 'Recupero barriere', kmPartenza: 31757, kmRientro: 31776 }, { ora: '2024-01-01T09:00:00.000Z', km: 5 }] } }],
  volontari: [{ id: 'x1', campi: { nome: 'Mario Rossi', email: 'm@x.it', stato: 'Attivo', idoneita: '2026-12-25' } }],
  formazione: [{ id: 'f1', campi: { titolo: 'Corso AIB', stato: 'programmata', data: '2027-01-05', ora: '20:30', luogo: 'Sede' } },
    { id: 'f2', campi: { titolo: 'Primo soccorso', stato: 'svolta', data: '2026-11-10', ore: 8, orePratica: 3, partecipanti: [{ id: 'x1', nome: 'Mario Rossi', pres: 'p' }, { id: 'zz', nome: 'Esterno', esterno: true }] } },
    { id: 'f3', campi: { titolo: 'Motosega', stato: 'svolta', data: '2026-11-15', ore: 4, orePratica: 4, verifica: true, partecipanti: [{ id: 'x1', pres: 'x', ore: 2, punti: 10 }] } }],
  ore: [{ id: 'o1', campi: { volId: 'x1', nome: 'Mario Rossi', data: '2026-11-20', ore: 3.5, tipo: 'Emergenza', rif: 'Allerta rossa' } }, { id: 'o2', campi: { volId: 'x1', data: '2026-11-03', ore: 4, tipo: 'Servizio programmato', rif: 'Manifestazione: Sagra' } }, { id: 'o3', campi: { nome: 'Mario Rossi', data: '2026-11-01', ore: 2, tipo: 'Servizio programmato', rif: 'Pulizia fossi' } }, { id: 'o4', campi: { volId: 'x1', data: '2024-01-01', ore: 9, tipo: 'Emergenza', rif: 'Vecchia' } }],
  controlli: [{ id: 'c1', campi: { nome: 'Estintori sede', categoria: 'Sicurezza', periodicita: 180, ultimoControllo: '2026-06-30' } }, { id: 'c2', campi: { nome: 'Radio', periodicita: 30 } }, { id: 'c3', campi: { nome: 'Lontano', periodicita: 365, ultimoControllo: '2026-12-01' } }],
  regole: [], utenti: [{ campi: { emailStato: 'no' } }, { campi: { emailStato: 'si' } }],
}, oggi);
const fg = n => r.fogli.find(f => f.nome === n);
assert.equal(fg('Materiali e mezzi').righe.length, 2);
assert.deepEqual(fg('Ispezioni e controlli').righe.map(x => x[1]), ['Radio', 'Corda', 'IMB1 - Imbrago', 'Estintori sede']); assert.ok(!JSON.stringify(r.fogli).includes('Lontano'));
assert.ok(fg('Materiali e mezzi').righe.some(x => /AB123CD/.test(x[1]) && x[3] === '10/12/2026' && x[5] === 'SCADUTA'));
assert.ok(fg('Materiali e mezzi').righe.some(x => /Estintore/.test(x[1]) && x[3] === '30/12/2026'));
assert.equal(fg('Scadenze volontari').righe.length, 1); assert.deepEqual([fg('Scadenze volontari').righe[0][0], fg('Scadenze volontari').righe[0][2]], ['Mario Rossi', '25/12/2026']);
assert.deepEqual(fg('Corsi in programma').righe[0], ['05/01/2027', '20:30', 'Corso AIB', 'Sede']);
assert.deepEqual(fg('Libro Km').righe, [['07/11/2026', 'Doblo [Autocarro] (AB123CD)', 'Pagetta Nicola', 'Recupero barriere', 31757, 31776, 19]]);
assert.deepEqual(fg('Formazione').righe, [['Mario Rossi', 1, 2, 5, 5, 10]]);   // Primo soccorso 8h (3 pratica) + Motosega 2h tutte di pratica; Motosega: 10/20 = 50% sotto soglia, niente certificato
assert.equal(fg('Email da confermare').righe.length, 1);
const o1 = r.ore[0]; assert.equal(o1.tot, 9.5); assert.deepEqual(o1.per, { emerg: 3.5, manif: 4, prev: 2, altro: 0 });
assert.deepEqual([o1.ultima.emerg.data, o1.ultima.manif.rif, o1.ultima.prev.rif], ['2026-11-20', 'Sagra', 'Pulizia fossi']); assert.equal(o1.dettaglio.length, 3);
assert.deepEqual(fg('Ore volontari').righe[0].slice(0, 8), ['Mario Rossi', 9.5, 3.5, 4, 2, 0, '20/11/2026', 'Allerta rossa']);
assert.match(r.testo, /file Excel allegato/); assert.match(r.testo, /Utenti con email da confermare: 1/);
assert.equal(fg('Ispezioni e controlli').righe[1][6], 'SCADUTA'); assert.equal(fg('Ispezioni e controlli').righe[2][4], '20/12/2026');
assert.ok(fg('Scadute da rinnovare').righe.length >= 3);
const vecchio = costruisciRiepilogo({ materiali: [{ id: 'm9', campi: { nome: 'Bombola', scadenza: '2024-01-10' } }], utenti: [] }, oggi);   // scaduta da quasi 3 anni: deve comparire
assert.ok(vecchio.fogli.find(y => y.nome === 'Scadute da rinnovare').righe.some(y => /Bombola/.test(y[1]) && y[3] === '10/01/2024'));
const { mesePrecedente } = await import('../scripts/riepilogo-mensile.mjs');
assert.deepEqual(mesePrecedente('2027-01-01'), { da: '2026-12-01', a: '2026-12-31', nome: 'dicembre 2026' }); assert.equal(mesePrecedente('2026-03-01').a, '2026-02-28');
const solo = costruisciRiepilogo({ volontari: [{ id: 'x1', campi: { nome: 'Mario Rossi', stato: 'Attivo' } }], ore: [{ id: 'a', campi: { volId: 'x1', data: '2026-11-30', ore: 2, tipo: 'Emergenza' } }, { id: 'b', campi: { volId: 'x1', data: '2026-10-31', ore: 5, tipo: 'Emergenza' } }, { id: 'c', campi: { volId: 'x1', data: '2026-12-02', ore: 7, tipo: 'Emergenza' } }], utenti: [] }, '2026-12-05');
assert.equal(solo.fogli.find(y => y.nome === 'Ore volontari').righe[0][1], 2);   // solo novembre: né ottobre né i primi giorni di dicembre
assert.match(solo.testo, /novembre 2026/);
assert.equal(r.oggetto, "Riepilogo mensile dicembre 2026");
try { const xl = await creaExcel(r.fogli); assert.ok(xl.length > 1000 && xl.slice(0, 2).toString() === 'PK', 'xlsx valido'); const ExcelJS = (await import('exceljs')).default; const w = new ExcelJS.Workbook(); await w.xlsx.load(xl); assert.deepEqual(w.worksheets.map(x => x.name), r.fogli.map(x => x.nome)); assert.equal(w.getWorksheet('Ore volontari').getRow(2).getCell(1).value, 'Mario Rossi'); } catch (e) { if (!/Cannot find package/.test(String(e.message))) throw e; console.log('exceljs non installato: prova xlsx saltata'); }
// rimanda via Gmail: Firebase crea solo il link, la mail parte dal gruppo
const k = { project_id: 'p' }; const chiam = [];
const f = async (u, o) => { chiam.push(u); if (u.includes('batchGet')) return { ok: true, json: async () => ({ users: [{ email: 'a@b.it', localId: 'u1', emailVerified: false }] }) };
  if (u.includes('sendOobCode')) { assert.equal(JSON.parse(o.body).returnOobLink, true); return { ok: true, status: 200, json: async () => ({ oobLink: 'https://p.firebaseapp.com/__/auth/action?oobCode=Z' }) }; } throw new Error(u); };
sent.length = 0; await rimandaConGmail(k, {}, f, 'a@b.it', env, tr);
assert.equal(sent.length, 1); assert.equal(sent[0].to, 'a@b.it'); assert.ok(sent[0].text.includes('oobCode=Z')); assert.ok(!chiam.some(u => u.includes('signInWithCustomToken')));
console.log('posta: ok');

// prova completa del riepilogo con Firestore finto: niente indirizzi finti, niente utenti da confermare, una mail per destinatario
{
  const { generateKeyPairSync } = await import('node:crypto');
  const { riepilogoMensile } = await import('../scripts/riepilogo-mensile.mjs');
  const kk = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const S = v => ({ stringValue: v });
  const doc = (id, campi) => ({ name: 'projects/p/databases/(default)/documents/x/' + id, fields: Object.fromEntries(Object.entries(campi).map(([k, v]) => [k, S(v)])) });
  const dati = {
    ruoli: [doc('bdg-eb1014c6f85a12b92d653bdd@badge.curtarolo.it', { role: 'Coordinatore' }), doc('mario@curtarolo.it', { role: 'Admin' }), doc('chiumenti.paolo@gmail.com', { role: 'Coordinatore' }), doc('simokikko@gmail.com', { role: 'Admin' }), doc('nonconf@gmail.com', { role: 'Admin' }), doc('volontario@gmail.com', { role: 'Volontario' })],
    utenti_sistema: [doc('nonconf@gmail.com', { emailStato: 'no' }), doc('simokikko@gmail.com', { emailStato: 'si' })],
  };
  const f = async (u) => {
    if (u.includes('oauth2.googleapis.com')) return { ok: true, json: async () => ({ access_token: 't' }) };
    const coll = (u.match(/documents\/(?:gruppi\/[^/]+\/)?([a-z_]+)\?/) || [])[1];
    return { ok: true, status: 200, json: async () => ({ documents: dati[coll] || [] }) };
  };
  const inv = []; const tr = { sendMail: async m => inv.push(m) };
  const log = [];
  const r2 = await riepilogoMensile({ env: { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@b.c', private_key: kk, project_id: 'p' }), SMTP_USER: 'g@gmail.com', SMTP_PASSWORD: 'x' }, fetch: f, trasporto: tr, log: m => log.push(m), ora: Date.parse('2026-12-19T09:00:00Z') });
  assert.deepEqual(inv.map(m => m.to).sort(), ['chiumenti.paolo@gmail.com', 'simokikko@gmail.com']);
  assert.equal(r2.inviato, 2); assert.equal(inv[0].attachments[0].filename, 'riepilogo_mensile_2026-12-19.xlsx'); assert.ok(inv[0].attachments[0].content.length > 1000);
}
console.log('riepilogo completo: ok');

// email «Domani ci sei»: solo a indirizzi veri e non da confermare, una per volontario
{
  const { mailDomaniCiSei, mailPromemoria } = await import('../scripts/calendario-push.mjs');
  const ev = { tipo: 'promemoria-si', id: 'e1', giorni: 1, c: { tipo: 'Manifestazione', titolo: 'Sagra di paese', data: '2026-12-20', ora: '15:30', luogo: 'Piazza' } };
  const m = mailDomaniCiSei(ev);
  assert.equal(m.oggetto, 'Domani ci sei · Manifestazione · Sagra di paese'); assert.match(m.testo, /Quando: 20\/12\/2026 ore 15:30/); assert.match(m.testo, /Dove: Piazza/);
  const inv = [];
  const n = await mailPromemoria(ev, ['mario@gmail.com', 'bdg-ab12@badge.curtarolo.it', 'solo@curtarolo.it', 'noconf@gmail.com', 'anna@libero.it'], new Set(['noconf@gmail.com']), { env: { SMTP_USER: 'g@gmail.com', SMTP_PASSWORD: 'x' }, trasporto: { sendMail: async x => inv.push(x) } });
  assert.equal(n, 2); assert.deepEqual(inv.map(x => x.to), ['mario@gmail.com', 'anna@libero.it']);
  assert.equal(await mailPromemoria(ev, ['mario@gmail.com'], new Set(), { env: {} }), 0, 'senza segreti non invia');
}
console.log('email domani ci sei: ok');
