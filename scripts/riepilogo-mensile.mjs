// Riepilogo mensile «tutto compreso» per Admin e Coordinatore, spedito per email dalla casella Gmail del gruppo.
// Una sola mail al mese (workflow riepilogo-mensile.yml, il primo del mese) con: scadenze di materiali e mezzi, scadenze dei volontari
// (idoneita', corsi, abilitazioni, attestati), regole di scadenza ricorrenti, corsi in programma e utenti con email da confermare.
// Legge soltanto, non scrive nulla. Richiede FIREBASE_SERVICE_ACCOUNT e, per spedire, SMTP_USER e SMTP_PASSWORD.
import { pathToFileURL } from 'node:url';
import { chiaveServizio, leggiCollezione } from './push.mjs';
import { elencoScadenze, scadenzeVolontari, scadenzeRegole } from './scadenze-push.mjs';
import { postaAttiva, inviaMail, indirizzoReale, spiegaErrore } from './posta.mjs';

const GIORNI_AVANTI = 31, MAX_SCADUTA = 90, MAX_RIGHE = 60;
const compatta = t => String(t || '').replace(/\s+/g, ' ').trim();
const oggiIso = (ora = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(ora));
const giorniA = (oggi, iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(oggi + 'T00:00:00Z')) / 86400000);
const dataIt = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

// Tiene le scadenze scadute da poco o in arrivo nel mese, in ordine di data. Funzione pura.
export function nelMese(elenco, oggi) {
  return elenco.map(s => Object.assign({}, s, { giorni: giorniA(oggi, s.data) })).filter(s => s.giorni >= -MAX_SCADUTA && s.giorni <= GIORNI_AVANTI).sort((a, b) => a.giorni - b.giorni);
}
const quando = x => x.giorni < 0 ? `SCADUTA il ${dataIt(x.data)}` : x.giorni === 0 ? 'scade OGGI' : `scade il ${dataIt(x.data)}`;
function blocco(titolo, righe) {
  if (!righe.length) return `${titolo}\nNessuna.\n`;
  return `${titolo} (${righe.length})\n` + righe.slice(0, MAX_RIGHE).join('\n') + (righe.length > MAX_RIGHE ? `\n… e altre ${righe.length - MAX_RIGHE}` : '') + '\n';
}

// Costruisce il testo. dati = { materiali, veicoli, volontari, formazione, regole, utenti }. Funzione pura.
export function costruisciRiepilogo(dati, oggi = oggiIso()) {
  const [a, m] = oggi.split('-'), mese = MESI[Number(m) - 1] + ' ' + a;
  const mm = nelMese(elencoScadenze(dati.materiali || [], dati.veicoli || []), oggi);
  const vv = nelMese(scadenzeVolontari(dati.volontari || [], dati.formazione || []), oggi);
  const rr = nelMese(scadenzeRegole(dati.regole || []), oggi);
  const corsi = (dati.formazione || []).filter(f => { const c = f.campi || {}; return c.stato === 'programmata' && c.titolo && /^\d{4}-\d{2}-\d{2}$/.test(c.data || '') && giorniA(oggi, c.data) >= 0 && giorniA(oggi, c.data) <= GIORNI_AVANTI; })
    .sort((x, y) => x.campi.data.localeCompare(y.campi.data));
  const daConfermare = (dati.utenti || []).filter(u => (u.campi || {}).emailStato === 'no').length;
  const sc = mm.filter(x => x.giorni < 0).length + vv.filter(x => x.giorni < 0).length + rr.filter(x => x.giorni < 0).length;
  const parti = [
    `Riepilogo di ${mese} - Protezione Civile Curtarolo\nScadenze già passate e in arrivo nei prossimi ${GIORNI_AVANTI} giorni.\n`,
    blocco('MATERIALI E MEZZI', mm.map(x => `- ${x.origine} ${compatta(x.nome)}: ${compatta(x.cosa)} ${quando(x)}`)),
    blocco('VOLONTARI (idoneità, corsi, abilitazioni, attestati)', vv.map(x => `- ${compatta(x.nome)}: ${compatta(x.cosa)} ${quando(x)}`)),
    blocco('REGOLE DI SCADENZA RICORRENTI', rr.map(x => `- ${compatta(x.nome)}: ${compatta(x.cosa)} ${quando(x)}`)),
    blocco('CORSI IN PROGRAMMA', corsi.map(f => `- ${dataIt(f.campi.data)}${f.campi.ora ? ' ore ' + f.campi.ora : ''}: ${compatta(f.campi.titolo)}${f.campi.luogo ? ' (' + compatta(f.campi.luogo) + ')' : ''}`)),
    `UTENTI CON EMAIL DA CONFERMARE\n${daConfermare ? daConfermare + ' (dettaglio in Amministrazione > Utenti).' : 'Nessuno.'}\n`,
  ];
  return { oggetto: `Riepilogo mensile ${mese}: ${mm.length + vv.length + rr.length} scadenze${sc ? ', ' + sc + ' già scadute' : ''}`, testo: parti.join('\n') + '\nMessaggio automatico del server di Gestione Emergenze.' };
}

export async function riepilogoMensile(opz = {}) {
  const env = opz.env || process.env, log = opz.log || console.log;
  if (!chiaveServizio(env)) throw new Error('Manca il segreto FIREBASE_SERVICE_ACCOUNT');
  if (!opz.trasporto && !postaAttiva(env)) { log('::warning::Posta NON attiva: mancano i segreti SMTP_USER e SMTP_PASSWORD'); return { saltato: true }; }
  const leggi = async (c) => (await leggiCollezione(c, opz)) || [];
  const [materiali, veicoli, volontari, formazione, regole, utenti, ruoli] = await Promise.all(['magazzino_materiali', 'veicoli_flotta', 'volontari', 'formazione', 'regole_scadenza', 'utenti_sistema', 'ruoli'].map(leggi));
  const dest = ruoli.filter(r => ['Admin', 'Coordinatore'].includes(String((r.campi || {}).role || '').trim())).map(r => String(r.id).toLowerCase()).filter(indirizzoReale);
  if (!dest.length) { log('::warning::Nessun Admin o Coordinatore con un indirizzo email vero: riepilogo non inviato'); return { saltato: true }; }
  const r = costruisciRiepilogo({ materiali, veicoli, volontari, formazione, regole, utenti }, oggiIso(opz.ora));
  try { await inviaMail(env, { a: dest, oggetto: r.oggetto, testo: r.testo }, opz.trasporto); } catch (e) { throw new Error('Invio non riuscito: ' + spiegaErrore(e)); }
  log(`Riepilogo mensile inviato a ${dest.length} indirizzi.`);
  return { inviato: dest.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  riepilogoMensile().then(() => process.exit(0)).catch(e => { console.error('::error::' + (e.message || e)); process.exit(1); });
}
