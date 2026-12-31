// Modulo «Turni e reperibilita'» dell'app 1: notifiche push per turni e cambi.
// L'app scrive nel campo «avviso» del documento cosa c'e' da notificare; qui si manda la notifica e si svuota il campo.
//   moduli_dati/turni/turni  avviso: nuovo (da confermare), fissato (gia' confermato dalla sala), cambiato, annullato, rifiuto (il volontario non puo')
//   moduli_dati/turni/cambi  avviso: cerca (ai colleghi adatti), ok (alla sala: da approvare), si / no (esito ai due volontari)
// Inoltre, una volta l'ora di giorno: promemoria al volontario 48 ore prima se non ha confermato, avviso alla sala 24 ore prima.
// Di notte (22-7) si manda solo cio' che riguarda turni che iniziano entro 12 ore; il resto resta in attesa fino al mattino.
// Letture: a vuoto 2 documenti e 2 interrogazioni senza risultati. «ruoli» si legge solo quando c'e' qualcosa da mandare.
// Gira dentro richieste-push.yml. Senza segreto FIREBASE_SERVICE_ACCOUNT, o a modulo spento, non fa nulla.
import { chiaveServizio, leggiCollezione, aggiornaCampi, inviaPush, leggiDocumenti, interrogaDa, interrogaUguale } from './push.mjs';
import { destinatari } from './viabilita-push.mjs';

const T = 'moduli_dati/turni/turni', C = 'moduli_dati/turni/cambi', P = 'moduli_dati/turni/persone', H = 3600e3;
const MM = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'], GG = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
// ora italiana come testo «AAAA-MM-GGTHH:MM», lo stesso formato che scrive l'app: si confronta come testo
export function oraItalia(ms) { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms)).replace(' ', 'T'); }
const giorno = (x) => { const [a, m, g] = String(x).slice(0, 10).split('-').map(Number); return `${GG[new Date(Date.UTC(a, m - 1, g)).getUTCDay()]} ${g} ${MM[m - 1]}`; };
export const quando = (c) => { const da = String(c.da), a = String(c.a), dopo = Date.parse(a + 'Z') - Date.parse(da + 'Z') <= 12 * H; return da.slice(0, 10) === a.slice(0, 10) || dopo ? `${giorno(da)}, ${da.slice(11)}-${a.slice(11)}` : `da ${giorno(da)} ore ${da.slice(11)} a ${giorno(a)} ore ${a.slice(11)}`; };
const cosa = (c) => `${c.se}, ${quando(c)}`;
const msg = (titolo, testo, tag, sez, urgente) => ({ titolo, testo, tag: 'turni-' + tag, icona: '🗓️', url: './?apri=mod_turni&sez=' + sez, urgente: !!urgente });

// livello sul modulo di un utente: eccezione personale, poi ruolo, poi predefinito del modulo
const DEF = { 'Operatore SOC': 'scrivi', Caposquadra: 'limitato', Operatore: 'leggi', Volontario: 'leggi' };
export function vede(r, permessi) {
  const ruolo = String((r.campi || {}).role || '').trim(), p = permessi || {}, k = 'mod_turni'; if (ruolo === 'Admin' || ruolo === 'Coordinatore') return true;
  return ((((p.utenti || {})[String(r.id).toLowerCase()]) || {})[k] || (((p.ruoli || {})[ruolo]) || {})[k] || DEF[ruolo] || 'nessuno') !== 'nessuno';
}

// Che cosa mandare. Ritorna [{ msg, vol: [volId], sala: true }]. «turni» e «cambi» sono i documenti con un avviso da mandare (gia' filtrati per la notte)
export function componi({ turni = [], cambi = [], persone = [], futuri = [], ora }) {
  const out = [], perVol = {};
  for (const { id, campi: c } of turni) {
    if (!(String(c.a) > ora)) continue;
    if (c.avviso === 'nuovo' && c.stato === 'attesa' && c.volId) (perVol[c.volId] = perVol[c.volId] || []).push(c);
    else if (c.avviso === 'fissato' && c.stato === 'conf' && c.volId) out.push({ vol: [c.volId], msg: msg('Hai un turno', cosa(c), 'fissato-' + id, 'io', c.vicino) });
    else if (c.avviso === 'cambiato' && ['attesa', 'conf'].includes(c.stato) && c.volId) out.push({ vol: [c.volId], msg: msg('Il tuo turno è cambiato', cosa(c), 'cambiato-' + id, 'io', c.vicino) });
    else if (c.avviso === 'annullato' && c.volId) out.push({ vol: [c.volId], msg: msg('Un tuo turno è stato tolto', cosa(c), 'tolto-' + id, 'io', c.vicino) });
    else if (c.avviso === 'rifiuto' && c.stato === 'no') out.push({ sala: true, msg: msg(`${c.nome} non può fare il turno`, cosa(c), 'rifiuto-' + id, 'sco', c.vicino) });
  }
  for (const [v, l] of Object.entries(perVol)) {
    l.sort((a, b) => (a.da < b.da ? -1 : 1));
    out.push({ vol: [v], msg: msg(l.length === 1 ? 'Nuovo turno da confermare' : `${l.length} nuovi turni da confermare`, l.slice(0, 2).map(cosa).join(' | ') + (l.length > 2 ? ` e altri ${l.length - 2}` : ''), 'nuovo-' + v, 'io', l.some(x => x.vicino)) });
  }
  for (const { id, campi: c } of cambi) {
    if (c.avviso === 'cerca' && c.stato === 'cerca' && String(c.da) > ora) {
      const occupati = new Set(futuri.map(x => x.campi).filter(x => x.volId && !['no', 'annullato'].includes(x.stato) && x.da < c.a && c.da < x.a).map(x => x.volId));
      out.push({ vol: persone.filter(p => p.id !== c.daVol && p.campi.operativo !== false && (p.campi.ruoli || []).includes(c.ru) && !occupati.has(p.id)).map(p => p.id), msg: msg(`${c.daNome} cerca il cambio`, `${cosa(c)}, ${String(c.ru).toLowerCase()}`, 'cerca-' + id, 'io', c.vicino) });
    } else if (c.avviso === 'ok' && c.stato === 'ok') out.push({ sala: true, msg: msg('Cambio di turno da approvare', `${c.aNome} al posto di ${c.daNome}: ${cosa(c)}`, 'ok-' + id, 'cam', c.vicino) });
    else if (c.avviso === 'si' && c.stato === 'si') { out.push({ vol: [c.daVol], msg: msg('Cambio approvato', `Subentra ${c.aNome}: ${cosa(c)}`, 'si-' + id, 'io', c.vicino) }); out.push({ vol: [c.aVol], msg: msg('Cambio approvato: il turno è tuo', cosa(c), 'si-' + id, 'io', c.vicino) }); }
    else if (c.avviso === 'no' && c.stato === 'no') out.push({ vol: [c.daVol, c.aVol].filter(Boolean), msg: msg('Cambio non approvato', `${cosa(c)}: resta di turno ${c.daNome}`, 'no-' + id, 'io', c.vicino) });
  }
  return out;
}
// Promemoria sui turni ancora da confermare. prom: '' -> '48' (volontario) -> '24' (sala). Chi ha appena ricevuto «nuovo» non riceve subito anche il promemoria
export function promemoria(attesa, ora, fra24, fra48, adesso = Date.now()) {
  const out = [], segna = [];
  for (const { id, campi: c } of attesa) {
    if (c.avviso || !c.volId || !(c.da > ora) || c.prom === '24') continue;
    if (c.da <= fra24) { out.push({ sala: true, msg: msg('Turno non ancora confermato', `${c.nome}: ${cosa(c)}`, 'manca-' + id, 'cal') }); if (c.prom !== '48') out.push({ vol: [c.volId], msg: msg('Ricorda di confermare il turno', cosa(c), 'ricorda-' + id, 'io') }); segna.push([id, '24']); }
    else if (c.da <= fra48 && c.prom !== '48' && !(adesso - Date.parse(c.avvisatoIl) < 12 * H)) { out.push({ vol: [c.volId], msg: msg('Ricorda di confermare il turno', cosa(c), 'ricorda-' + id, 'io') }); segna.push([id, '48']); }
  }
  return { out, segna };
}

export async function main(opz = {}) {
  const env = opz.env || process.env;
  if (!chiaveServizio(env)) { console.log('::warning::Push turni NON attive: manca il segreto FIREBASE_SERVICE_ACCOUNT'); return { saltato: true }; }
  const ms = opz.ora || Date.now(), o = Object.assign({}, opz, { env }), ora = oraItalia(ms), h = Number(ora.slice(11, 13)), notte = h >= 22 || h < 7, fra12 = oraItalia(ms + 12 * H);
  const impo = (await leggiDocumenti('impostazioni', ['moduli', 'permessi'], o)) || [], mod = impo.find(x => x.id === 'moduli'), permessi = (impo.find(x => x.id === 'permessi') || {}).campi;
  if (!mod || !(mod.campi.attivi && mod.campi.attivi.turni === true)) { console.log('Modulo Turni non attivo: niente da fare.'); return { spento: true }; }
  const pronti = (l) => l.filter(x => { x.campi.vicino = String(x.campi.a) > ora && String(x.campi.da) <= fra12; return !notte || x.campi.vicino; });
  const turni = pronti(await interrogaDa(T, 'avviso', 'a', o)), cambi = pronti(await interrogaDa(C, 'avviso', 'a', o));
  const giro = !notte && Number(ora.slice(14)) < 12;   // una volta l'ora (il giro parte ogni 5-10 minuti; se passa due volte, «prom» evita i doppioni)
  const pr = giro ? promemoria(await interrogaUguale(T, 'stato', 'attesa', o), ora, oraItalia(ms + 24 * H), oraItalia(ms + 48 * H), ms) : { out: [], segna: [] };
  const cerca = cambi.some(x => x.campi.avviso === 'cerca');
  const lista = componi({ turni, cambi, ora, persone: cerca ? await leggiCollezione(P, o) : [], futuri: cerca ? await interrogaDa(T, 'a', ora, o) : [] }).concat(pr.out);
  let errori = 0, inviate = 0;
  if (lista.length) {
    const ruoli = (await leggiCollezione('ruoli', o)) || [], sala = destinatari(ruoli, permessi, 'turni');
    for (const x of lista) {
      const email = x.sala ? sala : ruoli.filter(r => r.campi.volId && x.vol.includes(r.campi.volId) && vede(r, permessi)).map(r => String(r.id).toLowerCase());
      if (!email.length) continue;   // nessun utente collegato a quella scheda volontario
      try { await inviaPush(x.msg, Object.assign({}, o, { soloEmail: email })); inviate++; } catch (e) { errori++; console.log('::error::Push turni non inviata: ' + e.message); }
    }
  }
  if (errori) { process.exitCode = 1; return { inviate, errori }; }   // non si segna nulla: si riprova al prossimo giro (stesso tag: la notifica ripetuta sostituisce la precedente)
  const adesso = new Date(ms).toISOString();
  for (const x of turni) await aggiornaCampi(T, x.id, x.campi.avviso === 'nuovo' ? { avviso: '', avvisatoIl: adesso } : { avviso: '' }, o);
  for (const x of cambi) await aggiornaCampi(C, x.id, { avviso: '' }, o);
  for (const [id, v] of pr.segna) await aggiornaCampi(T, id, { prom: v }, o);
  console.log(`Push turni: ${inviate} notifiche (${turni.length} turni, ${cambi.length} cambi, ${pr.segna.length} promemoria)`);
  return { inviate };
}
if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) await main();
