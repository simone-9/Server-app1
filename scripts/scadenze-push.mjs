// Notifiche push (Firebase Cloud Messaging) di magazzino e mezzi, anche ad app chiusa. Due modi:
//   node scripts/scadenze-push.mjs scadenze  -> riepilogo delle SCADENZE nuove (una sola notifica per esecuzione) a Admin e Coordinatore:
//        materiali (data dell'articolo o dei suoi lotti) e mezzi non dismessi (bollo, revisione, assicurazione e scadenze aggiunte a mano).
//        Si avvisa quando una scadenza entra in una nuova fascia: entro 30 giorni, entro 7 giorni, oggi, scaduta. Una volta sola per fascia.
//   node scripts/scadenze-push.mjs guasti    -> GUASTO segnalato su un articolo o su un mezzo -> Admin, Coordinatore e Operatori SOC
// Gira su GitHub Actions (.github/workflows/scadenze-push.yml una volta al giorno, guasti-push.yml ogni pochi minuti e subito quando l'app segnala un guasto).
// Ricorda in «impostazioni/scadenze_push» cio' che ha gia' notificato; al primo avvio registra l'esistente senza notificare.
// Richiede il segreto FIREBASE_SERVICE_ACCOUNT. Senza, non fa nulla.
import { inviaPush, chiaveServizio, leggiCollezione, interrogaDa, aggiornaCampi } from './push.mjs';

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
    console.log(r.primo ? 'Primo avvio: scadenze esistenti registrate, nessun annuncio.' : `Scadenze nuove: ${r.nuove.length}, notifiche inviate: ${inviate}.`);
  }
  if (errori) process.exitCode = 1;
  return { inviate, errori };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) await main(process.argv[2] === 'guasti' ? 'guasti' : 'scadenze');
