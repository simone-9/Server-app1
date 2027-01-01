// Notifiche push (Firebase Cloud Messaging) del calendario attività, anche ad app chiusa:
//  - NUOVO EVENTO programmato (esercitazione, manifestazione, prevenzione...) -> a tutti gli utenti (esclusi i Monitor). Se gli eventi sono stati inseriti insieme, una notifica sola con il numero
//  - PROMEMORIA «Domani ci sei» il giorno prima a chi ha risposto «Ci sono» (push e, se la posta del gruppo e' configurata, anche email dalla casella Gmail)
//  - PROMEMORIA 3 giorni e 1 giorno prima -> a chi non ha ancora risposto «Ci sono / Forse / Non ci sono» (il giorno prima anche a chi ha risposto «Forse»)
// Gira su GitHub Actions (.github/workflows/calendario-push.yml) ogni 15 minuti e subito quando l'app lo avvia (dopo aver programmato un evento).
// Legge solo gli eventi recenti o futuri e ricorda in «impostazioni/calendario_push» cio' che ha gia' notificato. I promemoria partono tra le 8 e le 20 (ora italiana).
// Richiede il segreto FIREBASE_SERVICE_ACCOUNT. Senza, non fa nulla.
import { inviaPush, chiaveServizio, leggiCollezione, interrogaDa, scriviDocumento, leggiDocumenti, interrogaUguale } from './push.mjs';
import { postaAttiva, inviaMail, indirizzoReale, spiegaErrore } from './posta.mjs';

const FINESTRA_NUOVO_MS = 24 * 3600 * 1000;   // un evento programmato da piu' di un giorno non si annuncia piu'
const GIORNI_PROMEMORIA = [3, 1];
const ORA_DA = 8, ORA_A = 20;
const MAX_CHIAVI = 500;
const compatta = t => String(t || '').replace(/\s+/g, ' ').trim();
const breve = (t, n) => { const x = compatta(t); return x.length > n ? x.slice(0, n - 1).trim() + '…' : x; };
const parti = (ora) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ora)).map(x => [x.type, x.value])); return { oggi: `${p.year}-${p.month}-${p.day}`, ore: Number(p.hour) }; };
const giorniA = (oggi, iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(oggi + 'T00:00:00Z')) / 86400000);
const fine = c => (c.dataFine && c.dataFine >= c.data) ? c.dataFine : c.data;
const dataIt = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}` : ''; };
const quando = c => dataIt(c.data) + (c.ora && !c.tuttoGiorno ? ' ore ' + c.ora : '');

// Ritorna gli eventi da notificare e lo stato aggiornato. Funzione pura (provabile senza rete).
// stato = { nuovi: [id], promemoria: ['id|giorni'] } oppure null al primo avvio (si registrano gli eventi esistenti senza annunciarli).
export function daNotificare(eventi, stato, ora = Date.now()) {
  const primo = !stato, { oggi, ore } = parti(ora);
  const gia = { nuovi: new Set((stato && stato.nuovi) || []), promemoria: new Set((stato && stato.promemoria) || []) };
  const nuovi = [], promemoria = [], out = [];
  // appuntamenti inseriti insieme con un annuncio solo nelle ultime 12 ore: come per quelli singoli, l'annuncio basta e non parte subito anche il promemoria
  const annunci = eventi.map(e => e.campi || {}).filter(c => Number(c.annuncio) > 1).map(c => Date.parse(c.creato || '')).filter(t => !isNaN(t) && ora - t < 12 * 3600 * 1000);
  const gruppo = (c) => { const i = Date.parse(c.inserito || ''); return !isNaN(i) && annunci.some(t => t >= i && t - i < 15 * 60000); };
  for (const e of eventi) {
    const c = e.campi || {}; if (!c.titolo || !/^\d{4}-\d{2}-\d{2}$/.test(c.data || '')) continue;
    const t = Date.parse(c.creato || ''), annunciato = !gia.nuovi.has(e.id), recente = !isNaN(t) && ora - t <= FINESTRA_NUOVO_MS && t - ora < 60000;
    let appenaAnnunciato = false;
    if (annunciato && !isNaN(t) && fine(c) >= oggi && (primo || recente)) { nuovi.push(e.id); if (!primo) { out.push({ tipo: 'nuovo', id: e.id, c }); appenaAnnunciato = true; } }
    if (primo || ore < ORA_DA || ore >= ORA_A || appenaAnnunciato) continue;
    const n = giorniA(oggi, c.data); if (!GIORNI_PROMEMORIA.includes(n)) continue;
    if ((!isNaN(t) && ora - t < 12 * 3600 * 1000) || gruppo(c)) continue;   // appena programmato: l'annuncio basta
    const k = e.id + '|' + n; if (gia.promemoria.has(k)) continue;
    promemoria.push(k); out.push({ tipo: 'promemoria', id: e.id, c, giorni: n });
    if (n === 1) { const ks = e.id + '|1si'; if (!gia.promemoria.has(ks)) { promemoria.push(ks); out.push({ tipo: 'promemoria-si', id: e.id, c, giorni: 1 }); } }   // il giorno prima anche a chi ha detto «Ci sono»
  }
  return { eventi: out, stato: { nuovi: [...gia.nuovi, ...nuovi].slice(-MAX_CHIAVI), promemoria: [...gia.promemoria, ...promemoria].slice(-MAX_CHIAVI) }, primo };
}

// Email dei destinatari. ruoli = [{ id: email, campi: { role } }], adesioni = [{ campi: { eventoId, utente, stato } }], proposte = [{ campi: { eventoId, utente } }]
export function destinatari(ev, ruoli, adesioni, proposte) {
  const tutti = ruoli.filter(r => String((r.campi || {}).role || '').trim() !== 'Monitor').map(r => String(r.id).toLowerCase());
  if (ev.tipo === 'nuovo') return tutti;
  if (ev.tipo === 'promemoria-si') { const si = new Set(adesioni.map(a => a.campi || {}).filter(c => c.eventoId === ev.id && c.stato === 'si').map(c => String(c.utente || '').toLowerCase())); return tutti.filter(em => si.has(em)); }
  const risposte = new Map();
  for (const a of adesioni) { const c = a.campi || {}; if (c.eventoId === ev.id) risposte.set(String(c.utente || '').toLowerCase(), c.stato); }
  const proposti = new Set(proposte.filter(p => (p.campi || {}).eventoId === ev.id).map(p => String(p.campi.utente || '').toLowerCase()));
  return tutti.filter(em => !proposti.has(em) && (!risposte.has(em) || (ev.giorni === 1 && risposte.get(em) === 'forse')));
}

// Email «Domani ci sei» (la push resta il canale principale). Funzione pura.
export function mailDomaniCiSei(ev) {
  const c = ev.c, righe = [`${c.titolo}`, `Quando: ${dataIt(c.data)}/${String(c.data).slice(0, 4)}${c.ora && !c.tuttoGiorno ? ' ore ' + c.ora : ''}`];
  if (c.luogo) righe.push('Dove: ' + compatta(c.luogo));
  return { oggetto: 'Domani ci sei · ' + breve(c.tipo || 'Evento', 30) + ' · ' + breve(c.titolo, 50),
    testo: 'Ciao,\nti ricordiamo che domani hai confermato la tua presenza:\n\n' + righe.join('\n') + '\n\nSe non puoi più esserci, aggiorna la risposta dal calendario dell\'app.\n\nProtezione Civile Curtarolo' };
}
// Una email per volontario, solo a indirizzi veri e non «da confermare». Non blocca mai le notifiche: se non parte resta un avviso nel registro.
export async function mailPromemoria(ev, dest, nonConfermati, opz = {}) {
  const env = opz.env || process.env;
  if (!opz.trasporto && !postaAttiva(env)) return 0;
  const m = mailDomaniCiSei(ev); let n = 0;
  for (const a of dest.filter(x => indirizzoReale(x) && !nonConfermati.has(x))) {
    try { await inviaMail(env, { a, oggetto: m.oggetto, testo: m.testo }, opz.trasporto); n++; } catch (e) { console.log('::warning::Email promemoria non inviata: ' + spiegaErrore(e)); }
  }
  return n;
}

export function messaggio(ev) {
  const c = ev.c, dove = c.luogo ? ' · ' + breve(c.luogo, 40) : '', quanti = Number(c.annuncio) || 0;
  // inserimento di tanti appuntamenti insieme (app 3.457): solo il primo in ordine di data ha «creato» e porta il numero, quindi parte una notifica sola
  if (ev.tipo === 'nuovo' && quanti > 1) return { titolo: `${quanti} nuovi appuntamenti in calendario`, testo: breve(`Il primo: ${c.titolo} · ${quando(c)}${dove}. Apri il calendario per vederli e rispondere.`, 140), tag: 'calendario-new-' + ev.id, icona: '📅' };
  if (ev.tipo === 'nuovo') return { titolo: 'Nuovo evento · ' + breve(c.tipo || 'Calendario', 30), testo: breve(`${c.titolo} · ${quando(c)}${dove}. Rispondi: Ci sono / Forse / Non ci sono.`, 140), tag: 'calendario-new-' + ev.id, icona: '📅' };
  if (ev.tipo === 'promemoria-si') return { titolo: 'Domani ci sei · ' + breve(c.tipo || 'Evento', 30), testo: breve(`${c.titolo} · ${quando(c)}${dove}. Hai risposto «Ci sono»: se non puoi più, aggiorna la risposta dal calendario.`, 140), tag: `calendario-si-${ev.id}`, icona: '✅' };
  return { titolo: (ev.giorni === 1 ? 'Domani · ' : 'Tra 3 giorni · ') + breve(c.tipo || 'Evento', 30), testo: breve(`${c.titolo} · ${quando(c)}${dove}. Non hai ancora confermato: rispondi dal calendario.`, 140), tag: `calendario-ric-${ev.id}-${ev.giorni}`, icona: '⏰' };
}

// v3.403: promemoria dei CORSI IN PROGRAMMA (formazione con stato «programmata»), 3 e 1 giorno prima, solo agli iscritti (formazione_iscrizioni).
// corsi = [{ id, campi }], iscrizioni = [{ campi: { corsoId, volId } }], volontari = [{ id, campi: { email } }], gia = ['corsoId|giorni']. Funzione pura.
export function corsiDaNotificare(corsi, iscrizioni, volontari, gia, ora = Date.now()) {
  const { oggi, ore } = parti(ora), out = [], chiavi = [];
  if (ore < ORA_DA || ore >= ORA_A) return { out, chiavi };
  const mail = new Map(volontari.map(v => [v.id, String((v.campi || {}).email || '').trim().toLowerCase()]));
  for (const f of corsi) {
    const c = f.campi || {}; if (String(c.stato || '') !== 'programmata' || !c.titolo || !/^\d{4}-\d{2}-\d{2}$/.test(c.data || '')) continue;
    const n = giorniA(oggi, c.data), k = f.id + '|' + n; if (!GIORNI_PROMEMORIA.includes(n) || gia.includes(k)) continue;
    const dest = [...new Set(iscrizioni.filter(i => (i.campi || {}).corsoId === f.id).map(i => mail.get((i.campi || {}).volId)).filter(Boolean))];
    chiavi.push(k); if (dest.length) out.push({ id: f.id, c, giorni: n, dest, k });
  }
  return { out, chiavi };
}
export function messaggioCorso(x) {
  const c = x.c, dove = c.luogo ? ' · ' + breve(c.luogo, 40) : '';
  return { titolo: (x.giorni === 1 ? 'Domani corso · ' : 'Tra 3 giorni corso · ') + breve(c.titolo, 40), testo: breve(`${dataIt(c.data)}${c.ora ? ' ore ' + c.ora : ''}${dove}. Sei iscritto.`, 140), tag: `corso-ric-${x.id}-${x.giorni}`, icona: '🎓' };
}

export async function main(opz = {}) {
  const k = chiaveServizio(opz.env || process.env);
  if (!k) { console.log('::warning::Push NON attive: manca il segreto FIREBASE_SERVICE_ACCOUNT'); return { saltato: true }; }
  const ora = opz.ora || Date.now(), { oggi } = parti(ora), per = new Map();
  for (const [campo, da] of [['data', oggi], ['creato', new Date(ora - FINESTRA_NUOVO_MS).toISOString()]]) for (const r of (await interrogaDa('calendario_eventi', campo, da, opz)) || []) per.set(r.id, r);
  const impo = (await leggiDocumenti('impostazioni', ['calendario_push'], opz)) || [], stato = (impo.find(x => x.id === 'calendario_push') || {}).campi || null;
  const { eventi, stato: nuovo, primo } = daNotificare([...per.values()], stato, ora);
  let inviate = 0, errori = 0;
  if (eventi.length) {
    const ruoli = (await leggiCollezione('ruoli', opz)) || [], adesioni = (await leggiCollezione('calendario_adesioni', opz)) || [], proposte = (await leggiCollezione('calendario_proposte', opz)) || [];
    for (const ev of eventi) {
      const dest = destinatari(ev, ruoli, adesioni, proposte), m = messaggio(ev);
      if (!dest.length) { console.log(`Nessun utente da avvisare per ${ev.tipo} ${ev.id}.`); continue; }
      try {
        const e = await inviaPush(m, Object.assign({}, opz, { soloEmail: dest }));
        console.log(`Push ${ev.tipo} «${breve(ev.c.titolo, 30)}»: ${e.inviati}/${e.dispositivi} dispositivi, ${e.rimossi} rimossi`); inviate++;
        if (ev.tipo === 'promemoria-si' && (opz.trasporto || postaAttiva(opz.env || process.env))) {
          const nonConf = new Set(((await leggiCollezione('utenti_sistema', opz)) || []).filter(u => (u.campi || {}).emailStato === 'no').map(u => String(u.id).toLowerCase()));
          const nm = await mailPromemoria(ev, dest, nonConf, opz); if (nm) console.log(`Email «Domani ci sei» «${breve(ev.c.titolo, 30)}»: ${nm} inviate`);
        }
      } catch (e) {
        errori++; console.log('::error::Push ' + ev.tipo + ' ' + ev.id + ' non inviata: ' + e.message);
        const lista = ev.tipo === 'nuovo' ? nuovo.nuovi : nuovo.promemoria, chiave = ev.tipo === 'nuovo' ? ev.id : ev.id + '|' + (ev.tipo === 'promemoria-si' ? '1si' : ev.giorni);
        const i = lista.lastIndexOf(chiave); if (i >= 0) lista.splice(i, 1);   // si riprova alla prossima esecuzione
      }
    }
  }
  // corsi in programma: promemoria agli iscritti (stato proprio, senza primo avvio: iscriversi a un corso vicino e' voluto)
  try {
    const fo = (await interrogaUguale('formazione', 'stato', 'programmata', opz)) || [];
    const gia = (stato && stato.corsi) || [];
    // iscritti e volontari si leggono solo quando c'e' davvero un promemoria da preparare adesso
    if (corsiDaNotificare(fo, [], [], gia, ora).chiavi.length) {
      const isc = (await leggiCollezione('formazione_iscrizioni', opz)) || [], vol = (await leggiCollezione('volontari', opz)) || [];
      const r = corsiDaNotificare(fo, isc, vol, gia, ora); nuovo.corsi = [...gia, ...r.chiavi].slice(-MAX_CHIAVI);
      for (const x of r.out) {
        try { const e = await inviaPush(messaggioCorso(x), Object.assign({}, opz, { soloEmail: x.dest })); console.log(`Push corso «${breve(x.c.titolo, 30)}»: ${e.inviati}/${e.dispositivi} dispositivi`); inviate++; }
        catch (e) { errori++; console.log('::error::Push corso non inviata: ' + e.message); nuovo.corsi = nuovo.corsi.filter(k => k !== x.k); }
      }
    } else if (stato && stato.corsi) nuovo.corsi = stato.corsi;
    else if (fo.length) nuovo.corsi = [];
  } catch (e) { errori++; console.log('::error::Corsi in programma non elaborati: ' + e.message); }
  if (primo || inviate || errori || !stato || JSON.stringify(nuovo) !== JSON.stringify({ nuovi: stato.nuovi || [], promemoria: stato.promemoria || [], ...(nuovo.corsi ? { corsi: stato.corsi || [] } : {}) })) {
    // se non si salva cio' che e' stato inviato, al giro dopo ripartirebbe tutto: si riprova
    for (let n = 1; ; n++) { try { await scriviDocumento('impostazioni', 'calendario_push', Object.assign({}, nuovo, { aggiornato: new Date(ora).toISOString() }), opz); break; } catch (e) { if (n >= 3) throw e; await new Promise(x => setTimeout(x, n * 1000)); } }
  }
  console.log(primo ? 'Primo avvio: eventi esistenti registrati, nessun annuncio.' : `Notifiche da inviare: ${eventi.length}, inviate: ${inviate}.`);
  if (errori) process.exitCode = 1;
  return { inviate, errori, primo };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) await main();
