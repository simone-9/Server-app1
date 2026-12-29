// Notifica push (Firebase Cloud Messaging) dei NUOVI avvisi della bacheca dell'app, anche ad app chiusa.
// Gira su GitHub Actions (.github/workflows/bacheca-push.yml) ogni pochi minuti: legge la raccolta Firestore «bacheca_avvisi» con l'account di servizio,
// manda una push a tutti i dispositivi registrati (tranne a quelli di chi ha pubblicato l'avviso) e ricorda in «impostazioni/bacheca_push» quali avvisi ha già notificato.
// Le chiamate di attivazione ricevono un solo sollecito, dopo 30 minuti, verso chi non ha ancora risposto (con la sveglia entro la prima ora).
// Chi ha risposto «Ci sono» e dopo 10 minuti non ha ancora segnalato «Sono partito» / «Arrivo tra…» né è stato accreditato riceve un promemoria (una volta sola, solo lui).
// Compiti assegnati nei verbali di riunione (raccolta «verbali_compiti»): chi li riceve (e solo lui) ha una notifica per ogni compito nuovo, una volta sola.
// Richiede il segreto FIREBASE_SERVICE_ACCOUNT. Senza, non fa nulla.
import { inviaPush, chiaveServizio, scriviDocumento, leggiDocumenti, interrogaDa, interrogaUguale } from './push.mjs';

const MAX_ETA_MS = 24 * 3600 * 1000;
const FINESTRA_AVVISI_MS = 30 * 24 * 3600 * 1000;
const MAX_ETA_SVEGLIA_MS = 30 * 60 * 1000;   // una chiamata di attivazione vecchia di più di mezz'ora non fa più suonare la sveglia (arriva come notifica normale)   // gli avvisi più vecchi di un giorno non si notificano (sicurezza dopo un fermo prolungato)
const compatta = t => String(t || '').replace(/\s+/g, ' ').trim();
const breve = (t, n) => { const x = compatta(t); return x.length > n ? x.slice(0, n - 1).trim() + '…' : x; };
// toccando la notifica l'app apre la bacheca con questo avviso in cima (dalla v3.311; le versioni precedenti aprono la pagina iniziale come prima)
export const urlAvviso = (id) => './?apri=bacheca&avviso=' + encodeURIComponent(String(id || ''));
const oggiIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());   // AAAA-MM-GG

// Ritorna gli avvisi da notificare e lo stato aggiornato. Funzione pura (provabile senza rete).
export function daNotificare(avvisi, stato, ora = Date.now(), oggi = oggiIso()) {
  const gia = new Set(Array.isArray(stato && stato.notificati) ? stato.notificati : []);
  const primo = !stato || !Array.isArray(stato.notificati);
  const ids = avvisi.map(a => a.id);
  if (primo) return { invia: [], notificati: ids, primo: true };   // primo avvio: si memorizzano gli avvisi esistenti senza notificarli
  const invia = avvisi.filter(a => {
    const c = a.campi || {}, t = Date.parse(c.creato || '');
    return !gia.has(a.id) && c.titolo && !(c.scade && String(c.scade) < oggi) && (isNaN(t) || ora - t <= MAX_ETA_MS);
  }).sort((x, y) => String((x.campi || {}).creato || '').localeCompare(String((y.campi || {}).creato || '')));
  // si ricordano solo gli avvisi ancora presenti (quelli eliminati escono dall'elenco)
  return { invia, notificati: ids.filter(id => gia.has(id) || invia.some(a => a.id === id)), primo: false };
}

// Compiti nuovi da notificare all'assegnatario (solo compiti aperti, assegnati a qualcuno, creati nelle ultime 24 ore). Funzione pura.
export function compitiDaNotificare(compiti, stato, ora = Date.now()) {
  const ids = compiti.map(c => c.id);
  if (!stato || !Array.isArray(stato.compitiNotificati)) return { invia: [], notificati: ids, primo: true };   // primo avvio: si memorizzano i compiti esistenti senza notificarli
  const gia = new Set(stato.compitiNotificati);
  const invia = compiti.filter(c => {
    const f = c.campi || {}, t = Date.parse(f.creato || '');
    return !gia.has(c.id) && f.descrizione && f.assegnatoEmail && f.stato !== 'fatto' && (isNaN(t) || ora - t <= MAX_ETA_MS);
  });
  return { invia, notificati: ids.filter(id => gia.has(id) || invia.some(c => c.id === id)), primo: false };
}
const dataIt = d => String(d || '').slice(0, 10).split('-').reverse().join('/');

// Sollecito delle chiamate di attivazione: tra 30 e 120 minuti dalla pubblicazione, una sola volta, a chi non ha ancora risposto.
export const SOLLECITO_DOPO_MS = 30 * 60 * 1000, SOLLECITO_ENTRO_MS = 120 * 60 * 1000, SOLLECITO_SVEGLIA_MS = 60 * 60 * 1000;
export function daSollecitare(avvisi, notificati, stato, ora = Date.now(), oggi = oggiIso()) {
  const gia = new Set(Array.isArray(stato && stato.sollecitati) ? stato.sollecitati : []), avvisati = new Set(notificati || []);
  return avvisi.filter(a => {
    const c = a.campi || {}, t = Date.parse(c.creato || '');
    return c.chiamata === true && c.titolo && avvisati.has(a.id) && !gia.has(a.id) && !(c.scade && String(c.scade) < oggi)
      && !isNaN(t) && ora - t >= SOLLECITO_DOPO_MS && ora - t <= SOLLECITO_ENTRO_MS;
  });
}
// email di chi ha già risposto a un avviso (qualunque risposta)
export function hannoRisposto(risposte, avvisoId) {
  return [...new Set((risposte || []).filter(r => (r.campi || {}).avvisoId === avvisoId).map(r => String((r.campi || {}).utente || '').toLowerCase()).filter(Boolean))];
}

// Promemoria di partenza: «Ci sono» da almeno 10 minuti (e da meno di 3 ore), senza stato di viaggio e senza accreditamento, una sola volta per avviso e utente.
export const PARTENZA_DOPO_MS = 10 * 60 * 1000, PARTENZA_ENTRO_MS = 3 * 3600 * 1000;
export function daSollecitarePartenza(avvisi, risposte, stato, ora = Date.now(), oggi = oggiIso()) {
  const gia = new Set(Array.isArray(stato && stato.partenzaSollecitati) ? stato.partenzaSollecitati : []);
  const chiamate = new Map(avvisi.filter(a => { const c = a.campi || {}; return c.chiamata === true && c.titolo && !(c.scade && String(c.scade) < oggi); }).map(a => [a.id, a]));
  const per = new Map();
  for (const r of risposte || []) {
    const c = r.campi || {}, a = chiamate.get(c.avvisoId), em = String(c.utente || '').toLowerCase(), t = Date.parse(c.ts || '');
    if (!a || !em || c.risposta !== 'si' || c.stato || c.accreditato === true || isNaN(t)) continue;
    if (ora - t < PARTENZA_DOPO_MS || ora - t > PARTENZA_ENTRO_MS || gia.has(a.id + '__' + em)) continue;
    if (!per.has(a.id)) per.set(a.id, { avviso: a, email: [] });
    per.get(a.id).email.push(em);
  }
  return [...per.values()];
}

export async function main(opz = {}) {
  const k = chiaveServizio(opz.env || process.env);
  if (!k) { console.log('::warning::Push NON attive: manca il segreto FIREBASE_SERVICE_ACCOUNT'); return { saltato: true }; }
  // Solo gli avvisi degli ultimi 30 giorni e solo il documento di stato: non si rilegge ogni volta tutto lo storico.
  const avvisi = (await interrogaDa('bacheca_avvisi', 'creato', new Date((opz.ora || Date.now()) - FINESTRA_AVVISI_MS).toISOString(), opz)) || [];
  const impo = (await leggiDocumenti('impostazioni', ['bacheca_push'], opz)) || [], stato = (impo.find(x => x.id === 'bacheca_push') || {}).campi || null;
  const { invia, notificati, primo } = daNotificare(avvisi, stato, opz.ora, opz.oggi);
  let inviate = 0, errori = 0;
  for (const a of invia) {
    const c = a.campi, urgente = c.urgente === true, chiamata = c.chiamata === true, tc = Date.parse(c.creato || '');
    const allarme = chiamata && (isNaN(tc) || (opz.ora || Date.now()) - tc <= MAX_ETA_SVEGLIA_MS);
    try {
      const e = await inviaPush({ titolo: (chiamata ? 'CHIAMATA DI ATTIVAZIONE · ' : urgente ? 'URGENTE · ' : 'Nuovo avviso · ') + breve(c.titolo, 80), testo: breve(c.testo, 140), tag: 'bacheca-' + a.id, icona: chiamata || urgente ? '🚨' : '📌', allarme, urgente, avvisoId: a.id, url: urlAvviso(a.id) }, Object.assign({}, opz, { escludiEmail: [c.creatoEmail] }));
      console.log(`Push avviso «${breve(c.titolo, 40)}»: ${e.inviati}/${e.dispositivi} dispositivi, ${e.rimossi} rimossi`);
      inviate++;
    } catch (e) {
      errori++; console.log('::error::Push avviso non inviata: ' + e.message);
      const i = notificati.indexOf(a.id); if (i >= 0) notificati.splice(i, 1);   // si riprova alla prossima esecuzione
    }
  }
  // compiti dei verbali: una notifica a chi li riceve
  let compitiInviati = 0, compitiNotificati = Array.isArray(stato && stato.compitiNotificati) ? stato.compitiNotificati : null;
  try {
    const compiti = (await interrogaDa('verbali_compiti', 'creato', new Date((opz.ora || Date.now()) - MAX_ETA_MS).toISOString(), opz)) || [];
    const rc = compitiDaNotificare(compiti, stato, opz.ora);
    compitiNotificati = rc.notificati;
    for (const k of rc.invia) {
      const f = k.campi;
      try {
        const e = await inviaPush({ titolo: 'Nuovo compito per te', testo: breve(f.descrizione, 110) + (f.scadenza ? ' · entro il ' + dataIt(f.scadenza) : ''), tag: 'compito-' + k.id, icona: '📋', allarme: false, urgente: false, url: './?apri=areavol' }, Object.assign({}, opz, { soloEmail: [f.assegnatoEmail] }));
        console.log(`Push compito «${breve(f.descrizione, 40)}» a ${f.assegnatoEmail}: ${e.inviati}/${e.dispositivi} dispositivi`);
        compitiInviati++;
      } catch (e) { errori++; console.log('::error::Push compito non inviata: ' + e.message); const i = compitiNotificati.indexOf(k.id); if (i >= 0) compitiNotificati.splice(i, 1); }
    }
  } catch (e) { console.log('::warning::Compiti dei verbali non letti: ' + e.message); }
  // sollecito di chi non ha risposto alle chiamate di attivazione
  const ora = opz.ora || Date.now(), sollecitati = (Array.isArray(stato && stato.sollecitati) ? stato.sollecitati : []).filter(id => avvisi.some(a => a.id === id));
  let solleciti = 0;
  const daSoll = primo ? [] : daSollecitare(avvisi, notificati, stato, ora, opz.oggi);
  const haRisposte = !primo && avvisi.some(a => (a.campi || {}).chiamata === true);
  // per il promemoria di partenza contano solo le risposte delle ultime ore; per il sollecito si chiedono quelle della singola chiamata
  const risposte = haRisposte ? ((await interrogaDa('bacheca_risposte', 'ts', new Date(ora - PARTENZA_ENTRO_MS).toISOString(), opz)) || []) : [];
  if (daSoll.length) {
    for (const a of daSoll) {
      const c = a.campi, risp = hannoRisposto((await interrogaUguale('bacheca_risposte', 'avvisoId', a.id, opz)) || [], a.id), allarme = ora - Date.parse(c.creato) <= SOLLECITO_SVEGLIA_MS;
      try {
        const e = await inviaPush({ titolo: 'CHIAMATA DI ATTIVAZIONE · NON HAI ANCORA RISPOSTO · ' + breve(c.titolo, 60), testo: breve(c.testo, 120) || 'Apri l\'app e rispondi «Ci sono» o «Non ci sono».', tag: 'bacheca-' + a.id, icona: '🚨', allarme, urgente: true, avvisoId: a.id, url: urlAvviso(a.id) }, Object.assign({}, opz, { escludiEmail: risp.concat([c.creatoEmail]) }));
        console.log(`Sollecito chiamata «${breve(c.titolo, 40)}»: ${e.inviati}/${e.dispositivi} dispositivi (hanno già risposto ${risp.length})`);
        sollecitati.push(a.id); solleciti++;
      } catch (e) { errori++; console.log('::error::Sollecito non inviato: ' + e.message); }
    }
  }
  // promemoria di partenza a chi ha detto «Ci sono» e non si è ancora mosso
  const partenzaSoll = (Array.isArray(stato && stato.partenzaSollecitati) ? stato.partenzaSollecitati : []).filter(k => avvisi.some(a => k.startsWith(a.id + '__')));
  let promemoria = 0;
  const daPart = (primo || !haRisposte) ? [] : daSollecitarePartenza(avvisi, risposte, stato, ora, opz.oggi);
  for (const { avviso: a, email } of daPart) {
    const c = a.campi;
    try {
      const e = await inviaPush({ titolo: 'HAI RISPOSTO «CI SONO» · PARTI VERSO LA SEDE', testo: 'Apri l\'app e tocca «Sono partito» oppure «Arrivo tra…»: ' + breve(c.titolo, 60), tag: 'bacheca-' + a.id, icona: '🚨', allarme: false, urgente: true, avvisoId: a.id, url: urlAvviso(a.id) }, Object.assign({}, opz, { soloEmail: email }));
      console.log(`Promemoria di partenza «${breve(c.titolo, 40)}»: ${email.length} volontari, ${e.inviati}/${e.dispositivi} dispositivi`);
      email.forEach(em => partenzaSoll.push(a.id + '__' + em)); promemoria += email.length;
    } catch (e) { errori++; console.log('::error::Promemoria di partenza non inviato: ' + e.message); }
  }
  if (primo || inviate || compitiInviati || (compitiNotificati && (!stato || (stato.compitiNotificati || []).length !== compitiNotificati.length)) || errori || solleciti || promemoria || (stato && (stato.partenzaSollecitati || []).length !== partenzaSoll.length) || !stato || (stato.notificati || []).length !== notificati.length || (stato.sollecitati || []).length !== sollecitati.length) await scriviDocumento('impostazioni', 'bacheca_push', { notificati, sollecitati, partenzaSollecitati: partenzaSoll, ...(compitiNotificati ? { compitiNotificati } : {}), aggiornato: new Date().toISOString() }, opz);
  console.log(primo ? `Primo avvio: ${notificati.length} avvisi esistenti registrati, nessuna notifica.` : `Avvisi nuovi: ${invia.length}, notifiche inviate: ${inviate}.`);
  if (errori) process.exitCode = 1;
  return { inviate, errori, primo, solleciti, promemoria, compitiInviati };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) await main();
