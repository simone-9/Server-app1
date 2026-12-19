// Riepilogo mensile «tutto compreso» per Admin e Coordinatore, spedito per email dalla casella Gmail del gruppo.
// Una sola mail al mese (workflow riepilogo-mensile.yml, il primo del mese) con un file Excel allegato (un foglio per argomento): scadenze di materiali e mezzi, scadenze dei volontari
// (idoneita', corsi, abilitazioni, attestati), regole di scadenza ricorrenti, corsi in programma, ore dei volontari con le ultime attivita' e utenti con email da confermare.
// Legge soltanto, non scrive nulla. Richiede FIREBASE_SERVICE_ACCOUNT e, per spedire, SMTP_USER e SMTP_PASSWORD.
import { pathToFileURL } from 'node:url';
import { chiaveServizio, leggiCollezione } from './push.mjs';
import { elencoScadenze, scadenzeVolontari, scadenzeRegole } from './scadenze-push.mjs';
import { postaAttiva, inviaMail, indirizzoReale, spiegaErrore } from './posta.mjs';

const GIORNI_AVANTI = 31, MAX_SCADUTA = 90;
const compatta = t => String(t || '').replace(/\s+/g, ' ').trim();
const oggiIso = (ora = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(ora));
const giorniA = (oggi, iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(oggi + 'T00:00:00Z')) / 86400000);
const dataIt = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

// Tiene le scadenze scadute da poco o in arrivo nel mese, in ordine di data. Funzione pura.
export function nelMese(elenco, oggi) {
  return elenco.map(s => Object.assign({}, s, { giorni: giorniA(oggi, s.data) })).filter(s => s.giorni >= -MAX_SCADUTA && s.giorni <= GIORNI_AVANTI).sort((a, b) => a.giorni - b.giorni);
}

// Tipo di attivita' come nell'app (dvTipoOra): Emergenza ed Esercitazione = emergenza; Servizio programmato di una manifestazione = manifestazione;
// altro Servizio programmato = prevenzione; il resto = sede/altro.
export function tipoOra(o) {
  if (o.tipo === 'Emergenza' || o.tipo === 'Esercitazione') return 'emerg';
  if (o.tipo === 'Servizio programmato') return (o.manifId || /^Manifestazione/i.test(o.rif || '')) ? 'manif' : 'prev';
  return 'altro';
}
const ETICHETTA = { emerg: 'emergenza', manif: 'manifestazione', prev: 'prevenzione', altro: 'sede/altro' };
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
    const dettaglio = mie.filter(x => String(x.data).slice(0, 10) >= da).map(x => ({ data: String(x.data).slice(0, 10), tipo: ETICHETTA[tipoOra(x)], rif: compatta(String(x.rif || x.descrizione || '').replace(/^Manifestazione:\s*/i, '')), ore: Number(x.ore) || 0 })).sort((a, b) => b.data.localeCompare(a.data));
    righe.push({ nome: compatta(c.nome), per, tot, ult, ultima, dettaglio });
  }
  return righe.sort((a, b) => b.tot - a.tot || a.nome.localeCompare(b.nome));
}

// Ispezioni periodiche degli articoli di magazzino (DPI anticaduta e simili: ispezioneObbl + ispezioneMesi, come magIspezione dell'app) e controlli
// periodici (controlli_modelli: ultimoControllo + periodicita in giorni). Ritorna [{ tipo, nome, cosa, ultima, data, giorni }]; data vuota = mai eseguita. Funzione pura.
const okData = t => /^\d{4}-\d{2}-\d{2}/.test(String(t || ''));
const piuMesi = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); const g = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); d.setUTCDate(Math.min(g, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); return d.toISOString().slice(0, 10); };
export function ispezioniControlli(materiali, modelli, oggi) {
  const out = [], voce = (tipo, nome, cosa, ultima, data) => out.push({ tipo, nome, cosa, ultima: ultima || '', data: data || '', giorni: data ? giorniA(oggi, data) : null });
  for (const m of materiali) {
    const c = m.campi || {}, mesi = Math.round(Number(c.ispezioneMesi) || 0); if (!c.ispezioneObbl || mesi <= 0) continue;
    const nome = compatta(`${c.codice ? c.codice + ' - ' : ''}${c.nome || '-'}`);
    const base = okData(c.dataAcquisto) ? String(c.dataAcquisto).slice(0, 10) : okData(c.fabbricazione) ? String(c.fabbricazione).slice(0, 10) : '';
    const ult = okData(c.ultimaIspezione) ? String(c.ultimaIspezione).slice(0, 10) : '';
    voce('Ispezione articolo', nome, `ogni ${mesi} mesi`, ult, ult || base ? piuMesi(ult || base, mesi) : '');
    for (const [pezzo, d] of Object.entries(c.ispPezzi && typeof c.ispPezzi === 'object' ? c.ispPezzi : {})) if (okData(d)) voce('Ispezione articolo', nome, `pezzo ${compatta(pezzo)}, ogni ${mesi} mesi`, String(d).slice(0, 10), piuMesi(String(d).slice(0, 10), mesi));
  }
  for (const m of modelli) {
    const c = m.campi || {}; if (!c.nome) continue;
    const ult = okData(c.ultimoControllo) ? String(c.ultimoControllo).slice(0, 10) : '', per = parseInt(c.periodicita, 10) || 30;
    voce('Controllo periodico', compatta(c.nome), `${compatta(c.categoria)}${c.categoria ? ', ' : ''}ogni ${per} giorni`, ult, ult ? new Date(Date.parse(ult + 'T12:00:00Z') + per * 86400000).toISOString().slice(0, 10) : '');
  }
  // da fare: mai eseguite, scadute da meno di 90 giorni o in arrivo nel mese
  return out.filter(x => x.giorni === null || (x.giorni >= -MAX_SCADUTA && x.giorni <= GIORNI_AVANTI)).sort((a, b) => (a.giorni === null ? -1e9 : a.giorni) - (b.giorni === null ? -1e9 : b.giorni));
}

// Libro km degli ultimi 12 mesi: una riga per uscita, come il foglio «Libro Km» degli altri programmi. Funzione pura.
export function libroKm(veicoli, oggi) {
  const da = new Date(Date.parse(oggi + 'T00:00:00Z') - 365 * 86400000).toISOString().slice(0, 10), righe = [];
  for (const v of veicoli) {
    const c = v.campi || {}, nome = compatta(`${c.modello || ''}${c.tipologia ? ' [' + c.tipologia + ']' : ''}${c.targa ? ' (' + c.targa + ')' : ''}`) || compatta(c.targa) || v.id;
    for (const x of Array.isArray(c.viaggi) ? c.viaggi : []) {
      const t = Date.parse(x.ora || ''); if (!(t > 0)) continue;
      const d = oggiIso(t); if (d < da || d > oggi) continue;
      const kp = x.kmPartenza != null && x.kmPartenza !== '' ? Number(x.kmPartenza) : null, kf = x.kmRientro != null && x.kmRientro !== '' ? Number(x.kmRientro) : null;
      const dist = kp != null && kf != null && !isNaN(kp) && !isNaN(kf) ? Math.max(0, kf - kp) : (x.km != null && x.km !== '' && !isNaN(Number(x.km)) ? Number(x.km) : null);
      righe.push({ t, data: d, veicolo: nome, autista: compatta(x.autista), motivo: compatta(x.titolo || x.destinazione || x.tipologia), kp, kf, dist });
    }
  }
  return righe.sort((a, b) => b.t - a.t);
}

// Formazione degli ultimi 12 mesi per ogni volontario attivo: corsi frequentati (lezioni), ore di teoria e di pratica, certificati. Funzione pura.
// Ore come nell'app (fmOreDi): presenti con le ore effettive (o quelle del corso); pratica = ore di pratica della persona o del corso, mai piu' delle ore.
export function riepilogoFormazione(volontari, formazione, oggi) {
  const da = new Date(Date.parse(oggi + 'T00:00:00Z') - 365 * 86400000).toISOString().slice(0, 10);
  const corsi = formazione.map(f => f.campi || {}).filter(c => c.stato !== 'programmata' && /^\d{4}-\d{2}-\d{2}/.test(c.data || '') && String(c.data).slice(0, 10) >= da && String(c.data).slice(0, 10) <= oggi);
  const righe = [];
  for (const v of volontari) {
    const c = v.campi || {}; if (String(c.stato || '').trim() !== 'Attivo' || !c.nome) continue;
    let cert = 0, lez = 0, teo = 0, pra = 0;
    for (const f of corsi) {
      const p = (f.partecipanti || []).find(x => !x.esterno && ((x.id && x.id === v.id) || x.nome === c.nome)); if (!p || p.pres === 'a') continue;
      const ore = (p.ore != null && p.ore !== '') ? (Number(p.ore) || 0) : (Number(f.ore) || 0);
      const pr = Math.min(ore, p.orePratica != null && p.orePratica !== '' ? Number(p.orePratica) || 0 : Number(f.orePratica) || 0);
      lez++; teo += ore - pr; pra += pr;
      const max = Number(f.verificaMax) || 20, soglia = Number(f.verificaSoglia) || 70;
      const okTeo = !f.verifica || (p.punti != null && p.punti !== '' && (Number(p.punti) / max) * 100 >= soglia), okPra = !f.provaPratica || p.pratica === 'sup';
      if (okTeo && okPra) cert++;
    }
    righe.push({ nome: compatta(c.nome), cert, lez, teo, pra, tot: teo + pra });
  }
  return righe.sort((a, b) => b.tot - a.tot || a.nome.localeCompare(b.nome));
}

// Costruisce il riepilogo: testo breve per l'email e fogli per l'Excel allegato. dati = { materiali, veicoli, volontari, formazione, regole, utenti, ore }. Funzione pura.
export function costruisciRiepilogo(dati, oggi = oggiIso()) {
  const [a, m] = oggi.split('-'), mese = MESI[Number(m) - 1] + ' ' + a;
  const mm = nelMese(elencoScadenze(dati.materiali || [], dati.veicoli || []), oggi);
  const vv = nelMese(scadenzeVolontari(dati.volontari || [], dati.formazione || []), oggi);
  const rr = nelMese(scadenzeRegole(dati.regole || []), oggi);
  const corsi = (dati.formazione || []).filter(f => { const c = f.campi || {}; return c.stato === 'programmata' && c.titolo && /^\d{4}-\d{2}-\d{2}$/.test(c.data || '') && giorniA(oggi, c.data) >= 0 && giorniA(oggi, c.data) <= GIORNI_AVANTI; })
    .sort((x, y) => x.campi.data.localeCompare(y.campi.data));
  const ore = riepilogoOre(dati.volontari || [], dati.ore || [], oggi);
  const km = libroKm(dati.veicoli || [], oggi), form = riepilogoFormazione(dati.volontari || [], dati.formazione || [], oggi);
  const isp = ispezioniControlli(dati.materiali || [], dati.controlli || [], oggi);
  const daConf = (dati.utenti || []).filter(u => (u.campi || {}).emailStato === 'no');
  const sc = mm.filter(x => x.giorni < 0).length + vv.filter(x => x.giorni < 0).length + rr.filter(x => x.giorni < 0).length + isp.filter(x => x.giorni === null || x.giorni < 0).length;
  const stato = x => x.giorni < 0 ? 'SCADUTA' : x.giorni === 0 ? 'Scade oggi' : 'In scadenza';
  const colScad = [{ h: 'Chi / cosa', w: 34 }, { h: 'Voce', w: 30 }, { h: 'Data scadenza', w: 14 }, { h: 'Giorni', w: 9 }, { h: 'Stato', w: 13 }];
  const fogli = [
    { nome: 'Riepilogo', colonne: [{ h: 'Voce', w: 44 }, { h: 'Numero', w: 10 }], righe: [
      ['Scadenze materiali e mezzi', mm.length], ['Scadenze volontari', vv.length], ['Regole di scadenza ricorrenti', rr.length], ['Ispezioni e controlli periodici da fare', isp.length], ['Già scadute o mai eseguite (totale)', sc],
      [`Corsi in programma nei prossimi ${GIORNI_AVANTI} giorni`, corsi.length], ['Volontari attivi', ore.length], ['Uscite nel libro km (12 mesi)', km.length], ['Km percorsi (12 mesi)', km.reduce((t, x) => t + (x.dist || 0), 0)], ['Utenti con email da confermare', daConf.length]] },
    { nome: 'Materiali e mezzi', colonne: [{ h: 'Tipo', w: 12 }].concat(colScad), righe: mm.map(x => [x.origine, compatta(x.nome), compatta(x.cosa), dataIt(x.data), x.giorni, stato(x)]) },
    { nome: 'Scadenze volontari', colonne: colScad, righe: vv.map(x => [compatta(x.nome), compatta(x.cosa), dataIt(x.data), x.giorni, stato(x)]) },
    { nome: 'Regole ricorrenti', colonne: colScad, righe: rr.map(x => [compatta(x.nome), compatta(x.cosa), dataIt(x.data), x.giorni, stato(x)]) },
    { nome: 'Ispezioni e controlli', colonne: [{ h: 'Tipo', w: 20 }, { h: 'Articolo / controllo', w: 36 }, { h: 'Periodicità', w: 28 }, { h: 'Ultima volta', w: 13 }, { h: 'Prossima', w: 13 }, { h: 'Giorni', w: 9 }, { h: 'Stato', w: 16 }],
      righe: isp.map(x => [x.tipo, x.nome, x.cosa, dataIt(x.ultima), dataIt(x.data), x.giorni, x.giorni === null ? 'MAI ESEGUITA' : stato(x)]) },
    { nome: 'Corsi in programma', colonne: [{ h: 'Data', w: 12 }, { h: 'Ora', w: 8 }, { h: 'Corso', w: 40 }, { h: 'Luogo', w: 28 }], righe: corsi.map(f => [dataIt(f.campi.data), f.campi.ora || '', compatta(f.campi.titolo), compatta(f.campi.luogo)]) },
    { nome: 'Ore volontari', colonne: [{ h: 'Volontario', w: 28 }, { h: 'Ore totali 12 mesi', w: 16 }, { h: 'Emergenza', w: 12 }, { h: 'Manifestazione', w: 15 }, { h: 'Prevenzione', w: 13 }, { h: 'Sede/altro', w: 12 },
      { h: 'Ultima emergenza', w: 16 }, { h: 'Attività emergenza', w: 30 }, { h: 'Ultima manifestazione', w: 20 }, { h: 'Attività manifestazione', w: 30 }, { h: 'Ultima prevenzione', w: 18 }, { h: 'Attività prevenzione', w: 30 }],
      righe: ore.map(r => { const u = t => r.ultima[t] || {}; return [r.nome, r.tot, r.per.emerg, r.per.manif, r.per.prev, r.per.altro, dataIt(u('emerg').data), u('emerg').rif || '', dataIt(u('manif').data), u('manif').rif || '', dataIt(u('prev').data), u('prev').rif || '']; }) },
    { nome: 'Dettaglio ore', colonne: [{ h: 'Volontario', w: 28 }, { h: 'Data', w: 12 }, { h: 'Tipo', w: 16 }, { h: 'Attività', w: 42 }, { h: 'Ore', w: 8 }], righe: ore.flatMap(r => r.dettaglio.map(d => [r.nome, dataIt(d.data), d.tipo, d.rif, d.ore])) },
    { nome: 'Libro Km', colonne: [{ h: 'Data', w: 12 }, { h: 'Veicolo', w: 36 }, { h: 'Autista', w: 24 }, { h: 'Motivo', w: 34 }, { h: 'Km iniziali', w: 12 }, { h: 'Km finali', w: 12 }, { h: 'Distanza', w: 10 }],
      righe: km.map(x => [dataIt(x.data), x.veicolo, x.autista, x.motivo, x.kp, x.kf, x.dist]) },
    { nome: 'Formazione', colonne: [{ h: 'Cognome e nome', w: 28 }, { h: 'Certificati', w: 11 }, { h: 'Lezioni', w: 9 }, { h: 'Teoria (ore)', w: 12 }, { h: 'Pratica (ore)', w: 13 }, { h: 'Totale (ore)', w: 12 }],
      righe: form.map(x => [x.nome, x.cert, x.lez, x.teo, x.pra, x.tot]) },
    { nome: 'Email da confermare', colonne: [{ h: 'Utente', w: 36 }], righe: daConf.map(u => [String(u.id)]) },
  ];
  const testo = `Riepilogo di ${mese} - Protezione Civile Curtarolo\n\nTutti i dettagli sono nel file Excel allegato (un foglio per argomento).\n\n`
    + `- Scadenze di materiali e mezzi: ${mm.length}\n- Ispezioni e controlli periodici da fare: ${isp.length}\n- Scadenze dei volontari: ${vv.length}\n- Regole di scadenza ricorrenti: ${rr.length}\n- Già scadute: ${sc}\n`
    + `- Corsi in programma nei prossimi ${GIORNI_AVANTI} giorni: ${corsi.length}\n- Volontari attivi con le ore degli ultimi 12 mesi: ${ore.length}\n- Uscite nel libro km (12 mesi): ${km.length}\n- Utenti con email da confermare: ${daConf.length}\n\nMessaggio automatico del server di Gestione Emergenze.`;
  return { fogli, ore, oggetto: `Riepilogo mensile ${mese}`, testo };
}

// Cartella di lavoro Excel con un foglio per argomento. Ritorna un Buffer.
export async function creaExcel(fogli) {
  const mod = await import('exceljs'), ExcelJS = mod.default || mod;
  const wb = new ExcelJS.Workbook(); wb.creator = 'Gestione Emergenze';
  for (const f of fogli) {
    const ws = wb.addWorksheet(f.nome);
    ws.columns = f.colonne.map((c, i) => ({ header: c.h, key: 'c' + i, width: c.w }));
    for (const r of f.righe) ws.addRow(r);
    ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
    if (f.righe.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: f.colonne.length } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function riepilogoMensile(opz = {}) {
  const env = opz.env || process.env, log = opz.log || console.log;
  if (!chiaveServizio(env)) throw new Error('Manca il segreto FIREBASE_SERVICE_ACCOUNT');
  if (!opz.trasporto && !postaAttiva(env)) { log('::warning::Posta NON attiva: mancano i segreti SMTP_USER e SMTP_PASSWORD'); return { saltato: true }; }
  const leggi = async (c) => (await leggiCollezione(c, opz)) || [];
  const [materiali, veicoli, volontari, formazione, regole, utenti, ruoli, ore, controlli] = await Promise.all(['magazzino_materiali', 'veicoli_flotta', 'volontari', 'formazione', 'regole_scadenza', 'utenti_sistema', 'ruoli', 'ore_servizio', 'controlli_modelli'].map(leggi));
  // Admin e Coordinatore con un indirizzo vero e non risultato «da confermare» (emailStato = no); chi non e' negli utenti riceve comunque.
  const nonConfermati = new Set(utenti.filter(u => (u.campi || {}).emailStato === 'no').map(u => String(u.id).toLowerCase()));
  const dest = [...new Set(ruoli.filter(r => ['Admin', 'Coordinatore'].includes(String((r.campi || {}).role || '').trim())).map(r => String(r.id).toLowerCase()).filter(indirizzoReale).filter(e => !nonConfermati.has(e)))];
  // L'Admin principale (utente 0) puo' avere in «ruoli» un nome utente semplice e non il suo indirizzo vero: per questo c'e' un elenco fisso in piu'
  // (variabile del repository RIEPILOGO_EXTRA, indirizzi separati da virgola; di partenza l'indirizzo dell'Admin).
  for (const e of String(env.RIEPILOGO_EXTRA || 'simokikko@gmail.com').split(',').map(x => x.trim().toLowerCase()).filter(indirizzoReale)) if (!dest.includes(e)) dest.push(e);
  if (!dest.length) { log('::warning::Nessun Admin o Coordinatore con un indirizzo email vero: riepilogo non inviato'); return { saltato: true }; }
  const r = costruisciRiepilogo({ materiali, veicoli, volontari, formazione, regole, utenti, ore, controlli }, oggiIso(opz.ora));
  let allegati;
  try { allegati = [{ filename: `riepilogo_mensile_${oggiIso(opz.ora)}.xlsx`, content: await creaExcel(r.fogli), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }]; }
  catch (e) { throw new Error('Excel non creato: ' + (e.message || e)); }   // senza il file la mail sarebbe vuota: meglio un errore visibile
  // una mail per destinatario: gli indirizzi non si vedono tra loro
  let inviati = 0, errori = [];
  for (const a of dest) { try { await inviaMail(env, { a, oggetto: r.oggetto, testo: r.testo, allegati }, opz.trasporto); inviati++; } catch (e) { errori.push(spiegaErrore(e)); } }
  if (errori.length && !inviati) throw new Error('Invio non riuscito: ' + errori[0]);
  if (errori.length) log('::warning::Alcuni invii non riusciti: ' + errori[0]);
  const oscura = e => e.replace(/^(.).*?(@.*)$/, '$1***$2');
  log(`Riepilogo mensile inviato a ${inviati} indirizzi: ${dest.map(oscura).join(', ')}.`);
  return { inviato: inviati };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  riepilogoMensile().then(() => process.exit(0)).catch(e => { console.error('::error::' + (e.message || e)); process.exit(1); });
}
