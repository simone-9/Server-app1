// Notifiche push (Firebase Cloud Messaging) di magazzino e mezzi, anche ad app chiusa. Due modi:
//   node scripts/scadenze-push.mjs scadenze  -> riepilogo delle SCADENZE nuove (una sola notifica per esecuzione) a Admin e Coordinatore:
//        materiali (data dell'articolo o dei suoi lotti) e mezzi non dismessi (bollo, revisione, assicurazione e scadenze aggiunte a mano).
//        Si avvisa quando una scadenza entra in una nuova fascia: entro 30 giorni, entro 7 giorni, oggi, scaduta. Una volta sola per fascia.
//        v3.403: nella stessa esecuzione anche le scadenze dei VOLONTARI (idoneita', corsi e abilitazioni, abilitazioni di enti, attestati della formazione):
//        ogni volontario riceve le proprie (solo le sue), Admin e Coordinatore un riepilogo; e le «regole di scadenza ricorrenti» a data (a Admin e Coordinatore).
//   node scripts/scadenze-push.mjs guasti    -> GUASTO segnalato su un articolo o su un mezzo -> Admin, Coordinatore e Operatori SOC
// Gira su GitHub Actions (.github/workflows/scadenze-push.yml una volta al giorno, guasti-push.yml ogni pochi minuti e subito quando l'app segnala un guasto).
// Ricorda in «impostazioni/scadenze_push» cio' che ha gia' notificato; al primo avvio registra l'esistente senza notificare.
// Richiede il segreto FIREBASE_SERVICE_ACCOUNT. Senza, non fa nulla.
import { inviaPush, chiaveServizio, leggiCollezione, interrogaDa, aggiornaCampi } from './push.mjs';
import { postaAttiva, inviaMail, indirizzoReale, spiegaErrore } from './posta.mjs';

const FINESTRA_GUASTO_MS = 6 * 3600 * 1000;   // un guasto segnalato da piu' di 6 ore non si annuncia piu'
const MAX_CHIAVI = 3000;
const compatta = t => String(t || '').replace(/\s+/g, ' ').trim();
const breve = (t, n) => { const x = compatta(t); return x.length > n ? x.slice(0, n - 1).trim() + '…' : x; };
const oggiIso = (ora = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(ora));   // AAAA-MM-GG
const isoData = (s) => {   // accetta AAAA-MM-GG e GG/MM/AAAA
  const t = String(s || '').trim(); let m;
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  if ((m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
};
const giorniA = (oggi, iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(oggi + 'T00:00:00Z')) / 86400000);
const dataIt = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const dismesso = c => String(c.stato || '').trim() === 'Dismesso';
const nomeMezzo = (c) => `${c.targa || '-'} ${c.modello || c.tipologia || ''}`.trim();

// Elenco delle scadenze [{ k, origine, nome, cosa, data }] da materiali e mezzi. Funzione pura.
export function elencoScadenze(materiali, veicoli) {
  const out = [];
  for (const m of materiali) {
    const c = m.campi || {}, nome = `${c.codice ? c.codice + ' - ' : ''}${c.nome || '-'}`;
    const lotti = (Array.isArray(c.lotti) ? c.lotti : []).filter(l => l && isoData(l.scadenza) && Number(l.qta) > 0);
    if (lotti.length) lotti.forEach((l, i) => out.push({ k: `m|${m.id}|lotto|${l.id || l.lotto || i}`, origine: 'Materiale', nome, cosa: 'lotto ' + (l.lotto || 's.n.'), data: isoData(l.scadenza) }));
    else if (isoData(c.scadenza)) out.push({ k: `m|${m.id}|scad`, origine: 'Materiale', nome, cosa: 'scadenza', data: isoData(c.scadenza) });
  }
  for (const v of veicoli) {
    const c = v.campi || {}; if (dismesso(c)) continue;
    const nome = nomeMezzo(c);
    [['bollo', 'Bollo'], ['revisione', 'Revisione'], ['assicurazione', 'Assicurazione']].forEach(([campo, et]) => { if (isoData(c[campo])) out.push({ k: `v|${v.id}|${campo}`, origine: 'Mezzo', nome, cosa: et, data: isoData(c[campo]) }); });
    (Array.isArray(c.scadExtra) ? c.scadExtra : []).forEach((e, i) => { if (e && isoData(e.data)) out.push({ k: `v|${v.id}|extra|${compatta(e.nome) || i}`, origine: 'Mezzo', nome, cosa: compatta(e.nome) || 'Scadenza', data: isoData(e.data) }); });
  }
  return out;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const addPeriodo = (iso, unita, n) => { const d = new Date(iso + 'T12:00:00Z'); if (unita === 'mesi') d.setUTCMonth(d.getUTCMonth() + n); else if (unita === 'anni') d.setUTCFullYear(d.getUTCFullYear() + n); else d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// Scadenze dei volontari attivi: [{ k, email, nome, cosa, data }]. Funzione pura.
// volontari = [{ id, campi }], formazione = [{ id, campi }] (solo corsi svolti con validita' in mesi: l'attestato scade a data + validita').
export function scadenzeVolontari(volontari, formazione = []) {
  const out = [], per = new Map();
  for (const v of volontari) {
    const c = v.campi || {}; if (String(c.stato || 'Attivo') !== 'Attivo') continue;
    const email = String(c.email || '').trim().toLowerCase(), nome = compatta(c.nome) || '-';
    const aggiungi = (chiave, cosa, data) => { const d = isoData(data); if (d) out.push({ k: `vol|${v.id}|${chiave}`, vol: v.id, email, nome, cosa, data: d }); };
    aggiungi('idoneita', 'idoneità sanitaria', c.idoneita);
    (Array.isArray(c.scadenze) ? c.scadenze : []).forEach((x, i) => { if (x && x.scad) aggiungi('s' + (compatta(x.nome) || i), compatta(x.nome) || 'scadenza', x.scad); });
    (Array.isArray(c.abilitazioniEnti) ? c.abilitazioniEnti : []).forEach((x, i) => { if (x && x.scadenza) aggiungi('a' + (x.id || i), compatta(x.titolo) || 'abilitazione', x.scadenza); });
    per.set(v.id, { email, nome });
  }
  // attestati della formazione: per ogni volontario e titolo conta solo il corso piu' recente
  const ult = new Map();
  for (const f of formazione) {
    const c = f.campi || {}, m = parseInt(c.validita, 10) || 0; if (!m || !ISO_RE.test(c.data || '') || String(c.stato || 'svolta') === 'programmata') continue;
    for (const p of (Array.isArray(c.partecipanti) ? c.partecipanti : [])) {
      if (!p || !p.id || p.esterno || !per.has(p.id)) continue;
      const key = p.id + '|' + compatta(c.titolo).toLowerCase(), prec = ult.get(key);
      if (!prec || c.data > prec.data) ult.set(key, { vol: p.id, titolo: compatta(c.titolo) || 'corso', data: c.data, m, fid: f.id });
    }
  }
  for (const u of ult.values()) { const a = per.get(u.vol); out.push({ k: `vol|${u.vol}|att|${u.titolo.toLowerCase()}`, vol: u.vol, email: a.email, nome: a.nome, cosa: 'attestato «' + u.titolo + '»', data: addPeriodo(u.data, 'mesi', u.m) }); }
  return out;
}

// Regole di scadenza ricorrenti «a data» (giorni, mesi, anni): [{ k, origine, nome, cosa, data }]. Quelle a contatore (ore, km) non hanno una data. Funzione pura.
export function scadenzeRegole(regole) {
  const out = [];
  for (const r of regole) {
    const c = r.campi || {}, ogni = Number(c.ogni) || 0, ult = isoData(c.ultimoValore);
    if (!ogni || !ult || !['giorni', 'mesi', 'anni'].includes(c.unita)) continue;
    out.push({ k: `reg|${r.id}`, origine: 'Regola', nome: compatta(c.nome) || 'regola', cosa: 'scadenza ricorrente', data: addPeriodo(ult, c.unita, ogni) });
  }
  return out;
}

// Messaggio personale per un volontario (contiene solo le sue scadenze).
export function messaggioPersonale(nuove, oggi = oggiIso()) {
  const ord = nuove.slice().sort((a, b) => a.giorni - b.giorni), una = ord[0];
  const quando = (x) => x.giorni < 0 ? 'è scaduta' : x.giorni === 0 ? 'scade oggi' : `scade il ${dataIt(x.data).slice(0, 5)}`;
  const testo = ord.length === 1 ? `${una.cosa}: ${quando(una)}. Contatta la sala per rinnovarla.` : ord.slice(0, 3).map(x => `${breve(x.cosa, 30)} (${x.giorni < 0 ? 'scaduta' : dataIt(x.data).slice(0, 5)})`).join('; ') + (ord.length > 3 ? '…' : '') + '.';
  return { titolo: ord.length === 1 ? 'Una tua scadenza' : `${ord.length} tue scadenze`, testo: breve(testo, 160), tag: 'scadenza-pers-' + oggi, icona: '⏳' };
}

// Riepilogo per Admin e Coordinatore sulle scadenze dei volontari e delle regole ricorrenti.
export function messaggioRiepilogoVolontari(nuove, oggi = oggiIso()) {
  const n = (f) => nuove.filter(x => x.fascia === f).length;
  const parti = [n('scaduta') ? `${n('scaduta')} scadut${n('scaduta') === 1 ? 'a' : 'e'}` : '', n('oggi') ? `${n('oggi')} oggi` : '', n('7') ? `${n('7')} entro 7 giorni` : '', n('30') ? `${n('30')} entro 30 giorni` : ''].filter(Boolean);
  const ord = nuove.slice().sort((a, b) => a.giorni - b.giorni).slice(0, 3).map(x => `${breve(x.nome, 24)}: ${breve(x.cosa, 24)}`);
  return { titolo: 'Scadenze volontari e regole', testo: breve(parti.join(', ') + ' · ' + ord.join('; ') + (nuove.length > 3 ? '…' : ''), 160), tag: 'scadenza-riep-' + oggi, icona: '⏳' };
}

// Fascia di una scadenza: 'scaduta', 'oggi', '7' (entro 7 giorni), '30' (entro 30 giorni) oppure null (ancora lontana).
export function fascia(giorni) { return giorni < 0 ? 'scaduta' : giorni === 0 ? 'oggi' : giorni <= 7 ? '7' : giorni <= 30 ? '30' : null; }
const MAX_SCADUTA_GG = 14;   // una scadenza gia' passata da piu' di due settimane (es. inserita da un'importazione) non si annuncia

// Ritorna le scadenze nuove da notificare e le chiavi ricordate. stato = { visti: [chiave] } oppure null al primo avvio. Funzione pura.
export function scadenzeNuove(elenco, stato, oggi = oggiIso()) {
  const primo = !stato || !Array.isArray(stato.visti), gia = new Set(primo ? [] : stato.visti);
  const nuove = [], visti = [];
  for (const s of elenco) {
    const g = giorniA(oggi, s.data), f = fascia(g); if (!f) continue;
    const chiave = `${s.k}|${s.data}|${f}`; visti.push(chiave);
    if (!primo && !gia.has(chiave) && !(f === 'scaduta' && g < -MAX_SCADUTA_GG)) nuove.push(Object.assign({}, s, { giorni: g, fascia: f }));
  }
  // si ricordano le fasce gia' raggiunte (anche quelle superate, cosi' non si ripetono) delle scadenze ancora presenti
  const presenti = new Set(elenco.map(s => `${s.k}|${s.data}|`));
  const conservate = [...gia].filter(k => { const i = k.lastIndexOf('|'); return presenti.has(k.slice(0, i + 1)); });
  return { nuove, visti: [...new Set([...conservate, ...visti])].slice(-MAX_CHIAVI), primo };
}

export function messaggioScadenze(nuove, oggi = oggiIso()) {
  const n = (f) => nuove.filter(x => x.fascia === f).length, scad = n('scaduta'), oggiN = n('oggi'), sett = n('7'), mese = n('30');
  const parti = [scad ? `${scad} scadut${scad === 1 ? 'a' : 'e'}` : '', oggiN ? `${oggiN} scadono oggi` : '', sett ? `${sett} entro 7 giorni` : '', mese ? `${mese} entro 30 giorni` : ''].filter(Boolean);
  const ord = nuove.slice().sort((a, b) => a.giorni - b.giorni).slice(0, 3).map(x => `${breve(x.nome, 28)} (${x.cosa}, ${dataIt(x.data).slice(0, 5)})`);
  return { titolo: 'Scadenze magazzino e mezzi', testo: breve(parti.join(', ') + ': ' + ord.join('; ') + (nuove.length > 3 ? '…' : ''), 160), tag: 'logistica-scad-' + oggi, icona: '⏳' };
}

// Guasti da notificare: [{ k, origine, nome, descrizione, da }] per gli elementi con guasto recente non ancora annunciato. Funzione pura.
export function guastiNuovi(materiali, veicoli, stato, ora = Date.now()) {
  const primo = !stato || !Array.isArray(stato.guasti), gia = new Set(primo ? [] : stato.guasti), tutti = [], nuovi = [];
  const esamina = (lista, origine, nomeDi, pre) => { for (const x of lista) {
    const c = x.campi || {}, g = c.guasto; if (!g || typeof g !== 'object' || !g.ts || (origine === 'Mezzo' && dismesso(c))) continue;
    const k = `${pre}|${x.id}|${g.ts}`; tutti.push(k);
    const t = Date.parse(g.ts), recente = !isNaN(t) && ora - t <= FINESTRA_GUASTO_MS && t - ora < 60000;
    if (!primo && !gia.has(k) && recente) nuovi.push({ k, origine, nome: nomeDi(c), descrizione: String(g.descrizione || 'guasto'), da: String(g.da || '') });
  } };
  esamina(materiali, 'Materiale', c => `${c.codice ? c.codice + ' - ' : ''}${c.nome || '-'}`, 'gm');
  esamina(veicoli, 'Mezzo', nomeMezzo, 'gv');
  return { nuovi, guasti: [...new Set([...gia, ...tutti])].slice(-MAX_CHIAVI), primo };
}

export function messaggioGuasto(g) {
  return { titolo: (g.origine === 'Mezzo' ? 'Guasto mezzo · ' : 'Guasto materiale · ') + breve(g.nome, 40), testo: breve(`${g.descrizione}${g.da ? ' (segnalato da ' + g.da + ')' : ''}`, 140), tag: 'logistica-guasto-' + g.k.replace(/[^\w-]/g, '_'), icona: '🔧' };
}

// Elenco leggibile per la copia via email (dalla casella Gmail del gruppo). Funzioni pure.
const rigaMail = (x) => `- ${x.cosa}: ${x.giorni < 0 ? 'scaduta il ' + dataIt(x.data) : x.giorni === 0 ? 'scade oggi' : 'scade il ' + dataIt(x.data)}`;
export function mailPersonale(nuove) {
  const ord = nuove.slice().sort((a, b) => a.giorni - b.giorni);
  return { oggetto: ord.length === 1 ? 'Una tua scadenza' : ord.length + ' tue scadenze', testo: 'Ciao ' + compatta(ord[0].nome) + ',\nti ricordiamo queste scadenze:\n\n' + ord.map(rigaMail).join('\n') + '\n\nContatta la sala per rinnovarle.\n\nProtezione Civile Curtarolo' };
}
export function mailRiepilogo(nuove) {
  const ord = nuove.slice().sort((a, b) => a.giorni - b.giorni);
  return { oggetto: 'Scadenze volontari e regole: ' + ord.length, testo: 'Riepilogo delle scadenze entrate in una nuova fascia:\n\n' + ord.slice(0, 40).map(x => `- ${compatta(x.nome)}: ${x.cosa.replace(/\s+/g, ' ')} (${x.giorni < 0 ? 'scaduta il ' + dataIt(x.data) : x.giorni === 0 ? 'oggi' : dataIt(x.data)})`).join('\n') + (ord.length > 40 ? '\n… e altre ' + (ord.length - 40) : '') };
}
// La email e' una copia in piu' della push: se non parte non si perde nulla, si scrive solo un avviso nel registro.
async function copiaMail(env, a, m, opz) {
  if (!opz.trasporto && !postaAttiva(env)) return 0;
  const dest = [].concat(a).filter(indirizzoReale);
  if (!dest.length) return 0;
  try { await inviaMail(env, { a: dest, oggetto: m.oggetto, testo: m.testo }, opz.trasporto); return dest.length; }
  catch (e) { console.log('::warning::Email non inviata: ' + spiegaErrore(e)); return 0; }
}

const emailRuoli = (ruoli, ammessi) => ruoli.filter(r => ammessi.includes(String((r.campi || {}).role || '').trim())).map(r => String(r.id).toLowerCase());

export async function main(modo, opz = {}) {
  const k = chiaveServizio(opz.env || process.env);
  if (!k) { console.log('::warning::Push NON attive: manca il segreto FIREBASE_SERVICE_ACCOUNT'); return { saltato: true }; }
  const ora = opz.ora || Date.now();
  const impo = (await leggiCollezione('impostazioni', opz)) || [], stato = (impo.find(x => x.id === 'scadenze_push') || {}).campi || null;
  let inviate = 0, errori = 0;
  if (modo === 'guasti') {
    const da = new Date(ora - FINESTRA_GUASTO_MS).toISOString();
    const mat = (await interrogaDa('magazzino_materiali', 'guasto.ts', da, opz)) || [], vei = (await interrogaDa('veicoli_flotta', 'guasto.ts', da, opz)) || [];
    const r = guastiNuovi(mat, vei, stato, ora);
    if (r.nuovi.length) {
      const dest = emailRuoli((await leggiCollezione('ruoli', opz)) || [], ['Admin', 'Coordinatore', 'Operatore SOC']);
      for (const g of r.nuovi) {
        try { const e = await inviaPush(messaggioGuasto(g), Object.assign({}, opz, { soloEmail: dest })); console.log(`Push guasto «${breve(g.nome, 30)}»: ${e.inviati}/${e.dispositivi} dispositivi`); inviate++; }
        catch (e) { errori++; console.log('::error::Push guasto non inviata: ' + e.message); r.guasti = r.guasti.filter(x => x !== g.k); }   // si riprova alla prossima esecuzione
      }
    }
    // la lista dei guasti ricordati cresce soltanto: i campi si aggiornano solo se qualcosa e' cambiato
    if (r.primo || r.nuovi.length || !stato || JSON.stringify(r.guasti) !== JSON.stringify(stato.guasti || [])) await aggiornaCampi('impostazioni', 'scadenze_push', { guasti: r.guasti, aggiornatoGuasti: new Date(ora).toISOString() }, opz);
    console.log(r.primo ? 'Primo avvio: guasti esistenti registrati, nessun annuncio.' : `Guasti nuovi: ${r.nuovi.length}, notifiche inviate: ${inviate}.`);
  } else {
    const mat = (await leggiCollezione('magazzino_materiali', opz)) || [], vei = (await leggiCollezione('veicoli_flotta', opz)) || [];
    const r = scadenzeNuove(elencoScadenze(mat, vei), stato, oggiIso(ora));
    if (r.nuove.length) {
      const dest = emailRuoli((await leggiCollezione('ruoli', opz)) || [], ['Admin', 'Coordinatore']);
      try { const e = await inviaPush(messaggioScadenze(r.nuove, oggiIso(ora)), Object.assign({}, opz, { soloEmail: dest })); console.log(`Push scadenze (${r.nuove.length}): ${e.inviati}/${e.dispositivi} dispositivi`); inviate++; }
      catch (e) { errori++; console.log('::error::Push scadenze non inviata: ' + e.message); r.visti = r.visti.filter(c => !r.nuove.some(n => c.startsWith(n.k + '|'))); }
    }
    await aggiornaCampi('impostazioni', 'scadenze_push', { visti: r.visti, aggiornatoScadenze: new Date(ora).toISOString() }, opz);
    // v3.403: scadenze dei volontari e regole ricorrenti (stesse fasce, stesso modo di ricordare cio' che e' gia' stato notificato)
    try {
      const vol = (await leggiCollezione('volontari', opz)) || [], fo = (await leggiCollezione('formazione', opz)) || [], reg = (await leggiCollezione('regole_scadenza', opz)) || [];
      const elenco = scadenzeVolontari(vol, fo).concat(scadenzeRegole(reg)), sv = { visti: (stato && stato.vistiVol) || null };
      const rv = scadenzeNuove(elenco, sv.visti ? sv : null, oggiIso(ora));
      if (rv.nuove.length) {
        const ruoli = (await leggiCollezione('ruoli', opz)) || [], adm = emailRuoli(ruoli, ['Admin', 'Coordinatore']);
        const perVol = new Map(); for (const x of rv.nuove) if (x.vol && x.email) { if (!perVol.has(x.email)) perVol.set(x.email, []); perVol.get(x.email).push(x); }
        for (const [email, lista] of perVol) {
          try { const e = await inviaPush(messaggioPersonale(lista, oggiIso(ora)), Object.assign({}, opz, { soloEmail: [email] })); console.log(`Push scadenze personali: ${lista.length} voci, ${e.inviati}/${e.dispositivi} dispositivi`); inviate++; }
          catch (e) { errori++; console.log('::error::Push scadenze personali non inviata: ' + e.message); rv.visti = rv.visti.filter(c => !lista.some(n => c.startsWith(n.k + '|'))); continue; }
          if (await copiaMail(opz.env || process.env, email, mailPersonale(lista), opz)) console.log('Email scadenze personali inviata (1)');
        }
        try { const e = await inviaPush(messaggioRiepilogoVolontari(rv.nuove, oggiIso(ora)), Object.assign({}, opz, { soloEmail: adm })); console.log(`Push riepilogo volontari e regole (${rv.nuove.length}): ${e.inviati}/${e.dispositivi} dispositivi`); inviate++; }
        catch (e) { errori++; console.log('::error::Push riepilogo non inviata: ' + e.message); rv.visti = rv.visti.filter(c => !rv.nuove.some(n => c.startsWith(n.k + '|'))); }
        const nm = await copiaMail(opz.env || process.env, adm, mailRiepilogo(rv.nuove), opz); if (nm) console.log(`Email riepilogo inviata a Admin e Coordinatore (${nm})`);
      }
      await aggiornaCampi('impostazioni', 'scadenze_push', { vistiVol: rv.visti, aggiornatoVol: new Date(ora).toISOString() }, opz);
      console.log(rv.primo ? 'Primo avvio: scadenze dei volontari registrate, nessun annuncio.' : `Scadenze volontari e regole nuove: ${rv.nuove.length}.`);
    } catch (e) { errori++; console.log('::error::Scadenze volontari non elaborate: ' + e.message); }
    console.log(r.primo ? 'Primo avvio: scadenze esistenti registrate, nessun annuncio.' : `Scadenze nuove: ${r.nuove.length}, notifiche inviate: ${inviate}.`);
  }
  if (errori) process.exitCode = 1;
  return { inviate, errori };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) await main(process.argv[2] === 'guasti' ? 'guasti' : 'scadenze');
