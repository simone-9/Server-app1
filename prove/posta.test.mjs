import assert from 'node:assert/strict';
const { inviaMail, postaAttiva, indirizzoReale, spiegaErrore } = await import('../scripts/posta.mjs');
const { costruisciRiepilogo, creaExcelOre } = await import('../scripts/riepilogo-mensile.mjs');
const { rimandaConGmail } = await import('../scripts/verifica-email.mjs');
assert.equal(postaAttiva({}), false); assert.equal(await inviaMail({}, { a: 'a@b.it', oggetto: 'x', testo: 'y' }), false, 'senza segreti non invia');
assert.ok(!indirizzoReale('mario@curtarolo.it') && !indirizzoReale('mario') && indirizzoReale('mario@gmail.com'));
const sent = []; const tr = { sendMail: async m => sent.push(m) };
const env = { SMTP_USER: 'gruppo@gmail.com', SMTP_PASSWORD: 'x' };
assert.equal(await inviaMail(env, { a: ['a@b.it', 'x@curtarolo.it'], oggetto: 'Og\ngetto', testo: 'Ciao <b>', link: 'https://x.it/?a=1&b=2' }, tr), true);
assert.equal(sent[0].to, 'a@b.it'); assert.equal(sent[0].subject, 'Og getto'); assert.match(sent[0].from, /<gruppo@gmail.com>/);
assert.ok(sent[0].html.includes('&lt;b&gt;') && sent[0].html.includes('a=1&amp;b=2') && sent[0].text.includes('a=1&b=2'));
await assert.rejects(inviaMail(env, { a: 'x@curtarolo.it', oggetto: 'x', testo: 'y' }, tr));
assert.match(spiegaErrore({ code: 'EAUTH' }), /password per app/);
const oggi = '2026-12-19';
const r = costruisciRiepilogo({
  materiali: [{ id: 'm1', campi: { nome: 'Estintore', scadenza: '2026-12-30' } }, { id: 'm2', campi: { nome: 'Lontano', scadenza: '2027-06-01' } }],
  veicoli: [{ id: 'v1', campi: { targa: 'AB123CD', modello: 'Doblo', revisione: '2026-12-10' } }],
  volontari: [{ id: 'x1', campi: { nome: 'Mario Rossi', email: 'm@x.it', stato: 'Attivo', idoneita: '2026-12-25' } }],
  formazione: [{ id: 'f1', campi: { titolo: 'Corso AIB', stato: 'programmata', data: '2027-01-05', ora: '20:30', luogo: 'Sede' } }],
  ore: [{ id: 'o1', campi: { volId: 'x1', nome: 'Mario Rossi', data: '2026-11-20', ore: 3.5, tipo: 'Emergenza', rif: 'Allerta rossa' } }, { id: 'o2', campi: { volId: 'x1', data: '2026-10-03', ore: 4, tipo: 'Servizio programmato', rif: 'Manifestazione: Sagra' } }, { id: 'o3', campi: { nome: 'Mario Rossi', data: '2026-09-01', ore: 2, tipo: 'Servizio programmato', rif: 'Pulizia fossi' } }, { id: 'o4', campi: { volId: 'x1', data: '2024-01-01', ore: 9, tipo: 'Emergenza', rif: 'Vecchia' } }],
  regole: [], utenti: [{ campi: { emailStato: 'no' } }, { campi: { emailStato: 'si' } }],
}, oggi);
assert.match(r.testo, /Estintore.*30\/12\/2026/); assert.ok(!/Lontano/.test(r.testo));
assert.match(r.testo, /AB123CD.*SCADUTA il 10\/12\/2026/); assert.match(r.testo, /Mario Rossi: .*25\/12\/2026/);
assert.match(r.testo, /05\/01\/2027 ore 20:30: Corso AIB \(Sede\)/); assert.match(r.testo, /EMAIL DA CONFERMARE\n1 /);
assert.match(r.testo, /ORE DEI VOLONTARI\nNel file Excel allegato.*\(1 volontari attivi\)/);
const o1 = r.ore[0]; assert.equal(o1.tot, 9.5); assert.deepEqual(o1.per, { emerg: 3.5, manif: 4, prev: 2, altro: 0 });
assert.deepEqual([o1.ultima.emerg.data, o1.ultima.manif.rif, o1.ultima.prev.rif], ['2026-11-20', 'Sagra', 'Pulizia fossi']); assert.equal(o1.dettaglio.length, 3);
try { const xl = await creaExcelOre(r.ore, oggi); assert.ok(xl.length > 1000 && xl.slice(0, 2).toString() === 'PK', 'xlsx valido'); } catch (e) { if (!/Cannot find package/.test(String(e.message))) throw e; console.log('exceljs non installato: prova xlsx saltata'); }
assert.match(r.oggetto, /dicembre 2026: 3 scadenze, 1 già scadute/);
// rimanda via Gmail: Firebase crea solo il link, la mail parte dal gruppo
const k = { project_id: 'p' }; const chiam = [];
const f = async (u, o) => { chiam.push(u); if (u.includes('batchGet')) return { ok: true, json: async () => ({ users: [{ email: 'a@b.it', localId: 'u1', emailVerified: false }] }) };
  if (u.includes('sendOobCode')) { assert.equal(JSON.parse(o.body).returnOobLink, true); return { ok: true, status: 200, json: async () => ({ oobLink: 'https://p.firebaseapp.com/__/auth/action?oobCode=Z' }) }; } throw new Error(u); };
sent.length = 0; await rimandaConGmail(k, {}, f, 'a@b.it', env, tr);
assert.equal(sent.length, 1); assert.equal(sent[0].to, 'a@b.it'); assert.ok(sent[0].text.includes('oobCode=Z')); assert.ok(!chiam.some(u => u.includes('signInWithCustomToken')));
console.log('posta: ok');
