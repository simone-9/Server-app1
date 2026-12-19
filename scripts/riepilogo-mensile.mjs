// Riepilogo mensile «tutto compreso» per Admin e Coordinatore, spedito per email dalla casella Gmail del gruppo.
// Una sola mail al mese (workflow riepilogo-mensile.yml, il primo del mese) con: scadenze di materiali e mezzi, scadenze dei volontari
// (idoneita', corsi, abilitazioni, attestati), regole di scadenza ricorrenti, corsi in programma, ore dei volontari con le ultime attivita' e utenti con email da confermare.
// Legge soltanto, non scrive nulla. Richiede FIREBASE_SERVICE_ACCOUNT e, per spedire, SMTP_USER e SMTP_PASSWORD.
import { pathToFileURL } from 'node:url';
import { chiaveServizio, leggiCollezione } from './push.mjs';
import { elencoScadenze, scadenzeVolontari, scadenzeRegole } from './scadenze-push.mjs';
import { postaAttiva, inviaMail, indirizzoReale, spiegaErrore } from './posta.mjs';

const GIORNI_AVANTI = 31, MAX_SCADUTA = 90, MAX_RIGHE = 80;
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

// Tipo di attivita' come nell'app (dvTipoOra): Emergenza ed Esercitazione = emergenza; Servizio programmato di una manifestazione = manifestazione;
// altro Servizio programmato = prevenzione; il resto = sede/altro.
export function tipoOra(o) {
  if (o.tipo === 'Emergenza' || o.tipo === 'Esercitazione') return 'emerg';
  if (o.tipo === 'Servizio programmato') return (o.manifId || /^Manifestazione/i.test(o.rif || '')) ? 'manif' : 'prev';
  return 'altro';
}
const ETICHETTA = { emerg: 'emergenza', manif: 'manifestazione', prev: 'prevenzione', altro: 'sede/altro' };
const fmtOre = n => (Math.round(n * 10) / 10).toString().replace('.', ',');
// Per ogni volontario attivo: ore degli ultimi 12 mesi per tipo e ultima attivita' di ogni tipo con la data. Funzione pura.
export function riepilogoOre(volontari, ore, oggi) {
  const da = new Date(Date.parse(oggi + 'T00:00:00Z') - 365 * 86400000).toISOString().slice(0, 10);
  const righe = [];
  for (const v of volontari) {
    const c = v.campi || {}; if (String(c.stato || '').trim() !== 'Attivo' || !c.nome) continue;
    const mie = ore.filter(o => { const x = o.campi || o; return x.volId === v.id || (!x.volId && x.nome === c.nome); }).map(o => o.campi || o).filter(x => /^\d{4}-\d{2}-\d{2}/.test(x.data || '') && String(x.data).slice(0, 10) <= oggi);
    const per = { emerg: 0, manif: 0, prev: 0, altro: 0 }, ultima = {};
    for (const x of mie) {
      const t = tipoOra(x), d = String(x.data).slice(0, 10);
      if (d >= da) per[t] += Number(x.ore) || 0;
      if (!ultima[t] || d > ultima[t].data) ultima[t] = { data: d, rif: compatta(String(x.rif || x.descrizione || '').replace(/^Manifestazione:\s*/i, '')) };
    }
    const tot = per.emerg + per.manif + per.prev + per.altro;
    const ult = ['emerg', 'manif', 'prev'].filter(t => ultima[t]).map(t => `${ETICHETTA[t]} ${dataIt(ultima[t].data)}${ultima[t].rif ? ' (' + ultima[t].rif.slice(0, 40) + ')' : ''}`);
    righe.push({ nome: compatta(c.nome), per, tot, ult });
  }
  return righe.sort((a, b) => b.tot - a.tot || a.nome.localeCompare(b.nome));
}

// Costruisce il testo. dati = { materiali, veicoli, volontari, formazione, regole, utenti, ore }. Funzione pura.
export function costruisciRiepilogo(dati, oggi = oggiIso()) {
  const [a, m] = oggi.split('-'), mese = MESI[Number(m) - 1] + ' ' + a;
  const mm = nelMese(elencoScadenze(dati.materiali || [], dati.veicoli || []), oggi);
  const vv = nelMese(scadenzeVolontari(dati.volontari || [], dati.formazione || []), oggi);
  const rr = nelMese(scadenzeRegole(dati.regole || []), oggi);
  const corsi = (dati.formazione || []).filter(f => { const c = f.campi || {}; return c.stato === 'programmata' && c.titolo && /^\d{4}-\d{2}-\d{2}$/.test(c.data || '') && giorniA(oggi, c.data) >= 0 && giorniA(oggi, c.data) <= GIORNI_AVANTI; })
    .sort((x, y) => x.campi.data.localeCompare(y.campi.data));
  const ore = riepilogoOre(dati.volontari || [], dati.ore || [], oggi);
  const daConfermare = (dati.utenti || []).filter(u => (u.campi || {}).emailStato === 'no').length;
  const sc = mm.filter(x => x.giorni < 0).length + vv.filter(x => x.giorni < 0).length + rr.filter(x => x.giorni < 0).length;
  const parti = [
    `Riepilogo di ${mese} - Protezione Civile Curtarolo\nScadenze già passate e in arrivo nei prossimi ${GIORNI_AVANTI} giorni.\n`,
    blocco('MATERIALI E MEZZI', mm.map(x => `- ${x.origine} ${compatta(x.nome)}: ${compatta(x.cosa)} ${quando(x)}`)),
    blocco('VOLONTARI (idoneità, corsi, abilitazioni, attestati)', vv.map(x => `- ${compatta(x.nome)}: ${compatta(x.cosa)} ${quando(x)}`)),
    blocco('REGOLE DI SCADENZA RICORRENTI', rr.map(x => `- ${compatta(x.nome)}: ${compatta(x.cosa)} ${quando(x)}`)),
    blocco('CORSI IN PROGRAMMA', corsi.map(f => `- ${dataIt(f.campi.data)}${f.campi.ora ? ' ore ' + f.campi.ora : ''}: ${compatta(f.campi.titolo)}${f.campi.luogo ? ' (' + compatta(f.campi.luogo) + ')' : ''}`)),
    blocco('ORE DEI VOLONTARI ATTIVI, ultimi 12 mesi (emergenza / manifestazione / prevenzione / sede-altro) e ultime attività', ore.map(r => `- ${r.nome}: ${fmtOre(r.tot)} h (${fmtOre(r.per.emerg)} / ${fmtOre(r.per.manif)} / ${fmtOre(r.per.prev)} / ${fmtOre(r.per.altro)})${r.ult.length ? ' - ultime: ' + r.ult.join('; ') : ' - nessuna attività registrata'}`)),
    `UTENTI CON EMAIL DA CONFERMARE\n${daConfermare ? daConfermare + ' (dettaglio in Amministrazione > Utenti).' : 'Nessuno.'}\n`,
  ];
  return { oggetto: `Riepilogo mensile ${mese}: ${mm.length + vv.length + rr.length} scadenze${sc ? ', ' + sc + ' già scadute' : ''}`, testo: parti.join('\n') + '\nMessaggio automatico del server di Gestione Emergenze.' };
}

export async function riepilogoMensile(opz = {}) {
  const env = opz.env || process.env, log = opz.log || console.log;
  if (!chiaveServizio(env)) throw new Error('Manca il segreto FIREBASE_SERVICE_ACCOUNT');
  if (!opz.trasporto && !postaAttiva(env)) { log('::warning::Posta NON attiva: mancano i segreti SMTP_USER e SMTP_PASSWORD'); return { saltato: true }; }
  const leggi = async (c) => (await leggiCollezione(c, opz)) || [];
  const [materiali, veicoli, volontari, formazione, regole, utenti, ruoli, ore] = await Promise.all(['magazzino_materiali', 'veicoli_flotta', 'volontari', 'formazione', 'regole_scadenza', 'utenti_sistema', 'ruoli', 'ore_servizio'].map(leggi));
  const dest = ruoli.filter(r => ['Admin', 'Coordinatore'].includes(String((r.campi || {}).role || '').trim())).map(r => String(r.id).toLowerCase()).filter(indirizzoReale);
  if (!dest.length) { log('::warning::Nessun Admin o Coordinatore con un indirizzo email vero: riepilogo non inviato'); return { saltato: true }; }
  const r = costruisciRiepilogo({ materiali, veicoli, volontari, formazione, regole, utenti, ore }, oggiIso(opz.ora));
  try { await inviaMail(env, { a: dest, oggetto: r.oggetto, testo: r.testo }, opz.trasporto); } catch (e) { throw new Error('Invio non riuscito: ' + spiegaErrore(e)); }
  log(`Riepilogo mensile inviato a ${dest.length} indirizzi.`);
  return { inviato: dest.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  riepilogoMensile().then(() => process.exit(0)).catch(e => { console.error('::error::' + (e.message || e)); process.exit(1); });
}
