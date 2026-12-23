// Riepilogo mensile «tutto compreso» per Admin e Coordinatore, spedito per email dalla casella Gmail del gruppo.
// Una sola mail al mese (workflow riepilogo-mensile.yml, il primo del mese) con un file Excel allegato (un foglio per argomento): scadenze di materiali e mezzi, scadenze dei volontari
// (idoneita', corsi, abilitazioni, attestati), regole di scadenza ricorrenti, corsi in programma, ore dei volontari con le ultime attivita' e utenti con email da confermare.
// Legge soltanto, non scrive nulla. Richiede FIREBASE_SERVICE_ACCOUNT e, per spedire, SMTP_USER e SMTP_PASSWORD.
import { pathToFileURL } from 'node:url';
import { chiaveServizio, leggiCollezione } from './push.mjs';
import { elencoScadenze, scadenzeVolontari, scadenzeRegole } from './scadenze-push.mjs';
import { postaAttiva, inviaMail, indirizzoReale, spiegaErrore } from './posta.mjs';

const GIORNI_AVANTI = 31;
const compatta = t => String(t || '').replace(/\s+/g, ' ').trim();
const oggiIso = (ora = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(ora));
const giorniA = (oggi, iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(oggi + 'T00:00:00Z')) / 86400000);
const dataIt = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
// Mese precedente a quello di invio (mese solare intero): { da, a, nome }. Le statistiche (ore, km, formazione) valgono solo per questo periodo.
export function mesePrecedente(oggi) {
  const [y, m] = oggi.split('-').map(Number), d0 = new Date(Date.UTC(y, m - 2, 1)), d1 = new Date(Date.UTC(y, m - 1, 0));
  return { da: d0.toISOString().slice(0, 10), a: d1.toISOString().slice(0, 10), nome: MESI[d0.getUTCMonth()] + ' ' + d0.getUTCFullYear() };
}
const ultimi12 = oggi => ({ da: new Date(Date.parse(oggi + 'T00:00:00Z') - 365 * 86400000).toISOString().slice(0, 10), a: oggi });
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

// Tiene TUTTE le scadenze gia' scadute e non rinnovate (senza limite di tempo) e quelle in arrivo nel mese, in ordine di data. Funzione pura.
export function nelMese(elenco, oggi) {
  return elenco.map(s => Object.assign({}, s, { giorni: giorniA(oggi, s.data) })).filter(s => s.giorni <= GIORNI_AVANTI).sort((a, b) => a.giorni - b.giorni);
}

// Tipo di attivita' come nell'app (dvTipoOra): Emergenza ed Esercitazione = emergenza; Servizio programmato di una manifestazione = manifestazione;
// altro Servizio programmato = prevenzione; il resto = sede/altro.
export function tipoOra(o) {
  if (o.tipo === 'Emergenza' || o.tipo === 'Esercitazione') return 'emerg';
  if (o.tipo === 'Servizio programmato') return (o.manifId || /^Manifestazione/i.test(o.rif || '')) ? 'manif' : 'prev';
  return 'altro';
}
const ETICHETTA = { emerg: 'emergenza', manif: 'manifestazione', prev: 'prevenzione', altro: 'sede/altro' };
// Per ogni volontario attivo: ore del periodo dato (di norma il mese precedente) per tipo e ultima attivita' di ogni tipo con la data. Funzione pura.
export function riepilogoOre(volontari, ore, oggi, per_ = ultimi12(oggi)) {
  const da = per_.da, fine = per_.a;
  const righe = [];
  for (const v of volontari) {
    const c = v.campi || {}; if (String(c.stato || '').trim() !== 'Attivo' || !c.nome) continue;
    const mie = ore.filter(o => { const x = o.campi || o; return x.volId === v.id || (!x.volId && x.nome === c.nome); }).map(o => o.campi || o).filter(x => /^\d{4}-\d{2}-\d{2}/.test(x.data || '') && String(x.data).slice(0, 10) <= oggi);
    const per = { emerg: 0, manif: 0, prev: 0, altro: 0 }, ultima = {};
    for (const x of mie) {
      const t = tipoOra(x), d = String(x.data).slice(0, 10);
      if (d >= da && d <= fine) per[t] += Number(x.ore) || 0;
      if (!ultima[t] || d > ultima[t].data) ultima[t] = { data: d, rif: compatta(String(x.rif || x.descrizione || '').replace(/^Manifestazione:\s*/i, '')) };
    }
    const tot = per.emerg + per.manif + per.prev + per.altro;
    const ult = ['emerg', 'manif', 'prev'].filter(t => ultima[t]).map(t => `${ETICHETTA[t]} ${dataIt(ultima[t].data)}${ultima[t].rif ? ' (' + ultima[t].rif.slice(0, 40) + ')' : ''}`);
    const dettaglio = mie.filter(x => String(x.data).slice(0, 10) >= da && String(x.data).slice(0, 10) <= fine).map(x => ({ data: String(x.data).slice(0, 10), tipo: ETICHETTA[tipoOra(x)], rif: compatta(String(x.rif || x.descrizione || '').replace(/^Manifestazione:\s*/i, '')), ore: Number(x.ore) || 0 })).sort((a, b) => b.data.localeCompare(a.data));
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
  // da fare: mai eseguite, gia' scadute (qualsiasi ritardo) o in arrivo nel mese
  return out.filter(x => x.giorni === null || x.giorni <= GIORNI_AVANTI).sort((a, b) => (a.giorni === null ? -1e9 : a.giorni) - (b.giorni === null ? -1e9 : b.giorni));
}

// Libro km del periodo dato (di norma il mese precedente): una riga per uscita, come il foglio «Libro Km» degli altri programmi. Funzione pura.
export function libroKm(veicoli, oggi, per_ = ultimi12(oggi)) {
  const da = per_.da, righe = [];
  for (const v of veicoli) {
    const c = v.campi || {}, nome = compatta(`${c.modello || ''}${c.tipologia ? ' [' + c.tipologia + ']' : ''}${c.targa ? ' (' + c.targa + ')' : ''}`) || compatta(c.targa) || v.id;
    for (const x of Array.isArray(c.viaggi) ? c.viaggi : []) {
      const t = Date.parse(x.ora || ''); if (!(t > 0)) continue;
      const d = oggiIso(t); if (d < da || d > per_.a) continue;
      const kp = x.kmPartenza != null && x.kmPartenza !== '' ? Number(x.kmPartenza) : null, kf = x.kmRientro != null && x.kmRientro !== '' ? Number(x.kmRientro) : null;
      const dist = kp != null && kf != null && !isNaN(kp) && !isNaN(kf) ? Math.max(0, kf - kp) : (x.km != null && x.km !== '' && !isNaN(Number(x.km)) ? Number(x.km) : null);
      righe.push({ t, data: d, veicolo: nome, autista: compatta(x.autista), motivo: compatta(x.titolo || x.destinazione || x.tipologia), kp, kf, dist });
    }
  }
  return righe.sort((a, b) => b.t - a.t);
}

// Formazione del periodo dato (di norma il mese precedente) per ogni volontario attivo: corsi frequentati (lezioni), ore di teoria e di pratica, certificati. Funzione pura.
// Ore come nell'app (fmOreDi): presenti con le ore effettive (o quelle del corso); pratica = ore di pratica della persona o del corso, mai piu' delle ore.
export function riepilogoFormazione(volontari, formazione, oggi, per_ = ultimi12(oggi)) {
  const da = per_.da;
  const corsi = formazione.map(f => f.campi || {}).filter(c => c.stato !== 'programmata' && /^\d{4}-\d{2}-\d{2}/.test(c.data || '') && String(c.data).slice(0, 10) >= da && String(c.data).slice(0, 10) <= per_.a);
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
  const mp = mesePrecedente(oggi), ore = riepilogoOre(dati.volontari || [], dati.ore || [], oggi, mp);
  const km = libroKm(dati.veicoli || [], oggi, mp), form = riepilogoFormazione(dati.volontari || [], dati.formazione || [], oggi, mp);
  const isp = ispezioniControlli(dati.materiali || [], dati.controlli || [], oggi);
  const daConf = (dati.utenti || []).filter(u => (u.campi || {}).emailStato === 'no');
  const sc = mm.filter(x => x.giorni < 0).length + vv.filter(x => x.giorni < 0).length + rr.filter(x => x.giorni < 0).length + isp.filter(x => x.giorni === null || x.giorni < 0).length;
  const stato = x => x.giorni < 0 ? 'SCADUTA' : x.giorni === 0 ? 'Scade oggi' : 'In scadenza';
  // arretrato: tutto cio' che e' scaduto e non rinnovato (o mai eseguito), dal piu' vecchio
  const arretrato = [].concat(mm.filter(x => x.giorni < 0).map(x => [x.origine, compatta(x.nome), compatta(x.cosa), dataIt(x.data), -x.giorni]),
    vv.filter(x => x.giorni < 0).map(x => ['Volontario', compatta(x.nome), compatta(x.cosa), dataIt(x.data), -x.giorni]),
    rr.filter(x => x.giorni < 0).map(x => ['Regola ricorrente', compatta(x.nome), compatta(x.cosa), dataIt(x.data), -x.giorni]),
    isp.filter(x => x.giorni === null || x.giorni < 0).map(x => [x.tipo, x.nome, x.cosa, x.giorni === null ? 'mai eseguita' : dataIt(x.data), x.giorni === null ? null : -x.giorni]))
    .sort((p, q) => (q[4] === null ? 1e9 : q[4]) - (p[4] === null ? 1e9 : p[4]));
  const colScad = [{ h: 'Chi / cosa', w: 34 }, { h: 'Voce', w: 30 }, { h: 'Data scadenza', w: 14 }, { h: 'Giorni', w: 9 }, { h: 'Stato', w: 13 }];
  const fogli = [
    { nome: 'Riepilogo', dataIt: dataIt(oggi), urgente: (sc + daConf.length) > 0, avviso: (sc + daConf.length) > 0 ? `DA FARE: ${sc} voce/i scaduta/e o mai eseguita/e - ${daConf.length} email da confermare` : 'Tutto in regola: nessuna scadenza urgente.', colonne: [{ h: 'Voce', w: 44 }, { h: 'Numero', w: 10 }], righe: [
      ['Scadenze materiali e mezzi', mm.length, 'Materiali e mezzi', true], ['Scadenze volontari', vv.length, 'Scadenze volontari', true], ['Regole di scadenza ricorrenti', rr.length, 'Regole ricorrenti', true], ['Ispezioni e controlli periodici da fare', isp.length, 'Ispezioni e controlli', true], ['Già scadute o mai eseguite (totale)', sc, 'Scadute da rinnovare', true],
      [`Corsi in programma nei prossimi ${GIORNI_AVANTI} giorni`, corsi.length, 'Corsi in programma'], ['Volontari attivi', ore.length, 'Ore volontari'], [`Uscite nel libro km (${mp.nome})`, km.length, 'Libro Km'], [`Km percorsi (${mp.nome})`, km.reduce((t, x) => t + (x.dist || 0), 0)], ['Utenti con email da confermare', daConf.length, 'Email da confermare', true]] },
    { nome: 'Scadute da rinnovare', colonne: [{ h: 'Tipo', w: 22 }, { h: 'Chi / cosa', w: 36 }, { h: 'Voce', w: 32 }, { h: 'Data scadenza', w: 14 }, { h: 'Giorni di ritardo', w: 14 }], righe: arretrato, rosso: true },
    { nome: 'Materiali e mezzi', colonne: [{ h: 'Tipo', w: 12 }].concat(colScad), righe: mm.map(x => [x.origine, compatta(x.nome), compatta(x.cosa), dataIt(x.data), x.giorni, stato(x)]) },
    { nome: 'Scadenze volontari', colonne: colScad, righe: vv.map(x => [compatta(x.nome), compatta(x.cosa), dataIt(x.data), x.giorni, stato(x)]) },
    { nome: 'Regole ricorrenti', colonne: colScad, righe: rr.map(x => [compatta(x.nome), compatta(x.cosa), dataIt(x.data), x.giorni, stato(x)]) },
    { nome: 'Ispezioni e controlli', colonne: [{ h: 'Tipo', w: 20 }, { h: 'Articolo / controllo', w: 36 }, { h: 'Periodicità', w: 28 }, { h: 'Ultima volta', w: 13 }, { h: 'Prossima', w: 13 }, { h: 'Giorni', w: 9 }, { h: 'Stato', w: 16 }],
      righe: isp.map(x => [x.tipo, x.nome, x.cosa, dataIt(x.ultima), dataIt(x.data), x.giorni, x.giorni === null ? 'MAI ESEGUITA' : stato(x)]) },
    { nome: 'Corsi in programma', colonne: [{ h: 'Data', w: 12 }, { h: 'Ora', w: 8 }, { h: 'Corso', w: 40 }, { h: 'Luogo', w: 28 }], righe: corsi.map(f => [dataIt(f.campi.data), f.campi.ora || '', compatta(f.campi.titolo), compatta(f.campi.luogo)]) },
    { nome: 'Ore volontari', colonne: [{ h: 'Volontario', w: 28 }, { h: 'Ore totali ' + mp.nome, w: 20 }, { h: 'Emergenza', w: 12 }, { h: 'Manifestazione', w: 15 }, { h: 'Prevenzione', w: 13 }, { h: 'Sede/altro', w: 12 },
      { h: 'Ultima emergenza', w: 16 }, { h: 'Attività emergenza', w: 30 }, { h: 'Ultima manifestazione', w: 20 }, { h: 'Attività manifestazione', w: 30 }, { h: 'Ultima prevenzione', w: 18 }, { h: 'Attività prevenzione', w: 30 }],
      righe: ore.map(r => { const u = t => r.ultima[t] || {}; return [r.nome, r.tot, r.per.emerg, r.per.manif, r.per.prev, r.per.altro, dataIt(u('emerg').data), u('emerg').rif || '', dataIt(u('manif').data), u('manif').rif || '', dataIt(u('prev').data), u('prev').rif || '']; }) },
    { nome: 'Dettaglio ore', colonne: [{ h: 'Volontario', w: 28 }, { h: 'Data', w: 12 }, { h: 'Tipo', w: 16 }, { h: 'Attività', w: 42 }, { h: 'Ore', w: 8 }], righe: ore.flatMap(r => r.dettaglio.map(d => [r.nome, dataIt(d.data), d.tipo, d.rif, d.ore])) },
    { nome: 'Libro Km', colonne: [{ h: 'Data', w: 12 }, { h: 'Veicolo', w: 36 }, { h: 'Autista', w: 24 }, { h: 'Motivo', w: 34 }, { h: 'Km iniziali', w: 12 }, { h: 'Km finali', w: 12 }, { h: 'Distanza', w: 10 }],
      righe: km.map(x => [dataIt(x.data), x.veicolo, x.autista, x.motivo, x.kp, x.kf, x.dist]) },
    { nome: 'Formazione', colonne: [{ h: 'Cognome e nome', w: 28 }, { h: 'Certificati', w: 11 }, { h: 'Lezioni', w: 9 }, { h: 'Teoria (ore)', w: 12 }, { h: 'Pratica (ore)', w: 13 }, { h: 'Totale (ore)', w: 12 }],
      righe: form.map(x => [x.nome, x.cert, x.lez, x.teo, x.pra, x.tot]) },
    { nome: 'Email da confermare', colonne: [{ h: 'Utente', w: 36 }], righe: daConf.map(u => [String(u.id)]) },
  ];
  const testo = `Riepilogo di ${mese} - Protezione Civile Curtarolo\n\nTutti i dettagli sono nel file Excel allegato (un foglio per argomento). Le statistiche (ore, km, formazione) sono quelle di ${mp.nome}; le scadenze e le ispezioni sono aggiornate a oggi.\n\n`
    + `- Scadenze di materiali e mezzi: ${mm.length}\n- Ispezioni e controlli periodici da fare: ${isp.length}\n- Scadenze dei volontari: ${vv.length}\n- Regole di scadenza ricorrenti: ${rr.length}\n- Già scadute: ${sc}\n`
    + `- Corsi in programma nei prossimi ${GIORNI_AVANTI} giorni: ${corsi.length}\n- Volontari attivi con le ore di ${mp.nome}: ${ore.length}\n- Uscite nel libro km (${mp.nome}): ${km.length}\n- Utenti con email da confermare: ${daConf.length}\n\nMessaggio automatico del server di Gestione Emergenze.`;
  return { fogli, ore, oggetto: `Riepilogo mensile ${mese}`, testo };
}

// Cartella di lavoro Excel con un foglio per argomento. Ritorna un Buffer.
// Prima riga = intestazioni (cosi' filtri e ordinamento funzionano); date vere, zeri come "–", fogli vuoti con una scritta, stampa A4 adattata alla pagina.
const NAVY = 'FF1F3A5F', GRIGIO = 'FFF2F4F7', ROSSO_CH = 'FFF8D7DA', GIALLO_CH = 'FFFFF3CD';
export async function creaExcel(fogli) {
  const mod = await import('exceljs'), ExcelJS = mod.default || mod;
  const wb = new ExcelJS.Workbook(); wb.creator = 'Gestione Emergenze';
  const lato = { style: 'thin', color: { argb: 'FFD0D5DD' } }, bordo = { top: lato, bottom: lato, left: lato, right: lato };
  const comeData = v => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(typeof v === 'string' ? v : ''); return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : v; };
  const intest = (ws, n) => { const r = ws.getRow(1); r.height = 30; r.eachCell({ includeEmpty: true }, (c, i) => { if (i > n) return; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; c.border = bordo; }); };
  const stampa = (ws, orient) => { ws.pageSetup = { paperSize: 9, orientation: orient, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' }; ws.headerFooter.oddFooter = '&C&A - pagina &P di &N'; };
  const urgenti = fogli.find(f => f.nome === 'Riepilogo');
  for (const f of fogli) {
    if (f.nome === 'Riepilogo') {
      const ws = wb.addWorksheet('Riepilogo', { views: [{ showGridLines: false }], properties: { tabColor: { argb: NAVY } } });
      ws.columns = [{ width: 46 }, { width: 14 }, { width: 30 }];
      ws.getCell('A1').value = 'Protezione Civile Curtarolo - Riepilogo mensile'; ws.getCell('A1').font = { bold: true, size: 16, color: { argb: NAVY } };
      ws.getCell('A2').value = `Situazione al ${f.dataIt} - generato automaticamente da Gestione Emergenze`; ws.getCell('A2').font = { italic: true, color: { argb: 'FF667085' } };
      ws.mergeCells('A4:C4'); const b = ws.getCell('A4'); b.value = f.avviso; b.font = { bold: true, size: 12, color: { argb: f.urgente ? 'FF842029' : 'FF0F5132' } };
      b.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: f.urgente ? ROSSO_CH : 'FFD1E7DD' } }; b.alignment = { vertical: 'middle', indent: 1 }; ws.getRow(4).height = 28;
      ws.addRow([]); const h = ws.addRow(['Voce', 'Numero', 'Vai al foglio']); h.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }; c.border = bordo; });
      for (const [voce, num, foglio, urg] of f.righe) {
        const r = ws.addRow([voce, num, foglio ? '-> ' + foglio : '']); r.eachCell({ includeEmpty: true }, c => { c.border = bordo; });
        r.getCell(2).numFmt = '#,##0;-#,##0;"–"'; r.getCell(2).alignment = { horizontal: 'right' };
        if (foglio) r.getCell(3).value = { text: '-> ' + foglio, hyperlink: `#'${foglio}'!A1` }, r.getCell(3).font = { color: { argb: 'FF0563C1' }, underline: true };
        if (urg && num) [1, 2].forEach(i => { r.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ROSSO_CH } }; r.getCell(i).font = { bold: true, color: { argb: 'FF842029' } }; });
      }
      ws.addRow([]); ws.addRow(['Righe rosse = richiedono un intervento; "–" = nessun dato; linguetta grigia = foglio vuoto questo mese.']).getCell(1).font = { italic: true, color: { argb: 'FF667085' } };
      ws.pageSetup = { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1 }; continue;
    }
    const n = f.colonne.length, vuoto = !f.righe.length;
    const ws = wb.addWorksheet(f.nome, { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }], properties: { tabColor: { argb: vuoto ? 'FFBFBFBF' : (f.rosso || f.colonne.some(c => c.h === 'Stato') ? 'FFC0392B' : NAVY) } } });
    ws.columns = f.colonne.map((c, i) => ({ header: c.h, key: 'c' + i, width: Math.max(c.w, 10) }));
    if (vuoto) { ws.addRow(['Nessuna voce da segnalare questo mese.']).getCell(1).font = { italic: true, color: { argb: 'FF667085' } }; }
    f.righe.forEach((riga, k) => {
      const r = ws.addRow(riga.map((v, j) => (v === '' || v === undefined ? null : (f.nome === 'Ispezioni e controlli' && j === 3 && v === null ? 'mai eseguita' : comeData(v)))));
      r.eachCell({ includeEmpty: true }, (c, i) => {
        if (i > n) return; c.border = bordo;
        if (c.value instanceof Date) { c.numFmt = 'dd/mm/yyyy'; c.alignment = { horizontal: 'center' }; }
        else if (typeof c.value === 'number') { c.numFmt = Number.isInteger(c.value) ? '#,##0;-#,##0;"–"' : '#,##0.0;-#,##0.0;"–"'; c.alignment = { horizontal: 'right' }; }
        else c.alignment = { vertical: 'top', wrapText: true };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: f.rosso ? 'FFFDECEC' : (k % 2 ? GRIGIO : 'FFFFFFFF') } };
      });
    });
    intest(ws, n);
    if (!vuoto) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: n } };
    const iS = f.colonne.findIndex(c => c.h === 'Stato');
    if (iS >= 0 && !vuoto) { const col = String.fromCharCode(65 + iS), rng = `${col}2:${col}${f.righe.length + 1}`;
      ws.addConditionalFormatting({ ref: rng, rules: [
        { type: 'expression', formulae: [`ISNUMBER(SEARCH("SCAD",${col}2))*NOT(ISNUMBER(SEARCH("IN SCAD",${col}2)))+ISNUMBER(SEARCH("MAI",${col}2))`], priority: 1, style: { font: { bold: true, color: { argb: 'FF842029' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: ROSSO_CH } } } },
        { type: 'expression', formulae: [`ISNUMBER(SEARCH("Scade oggi",${col}2))+ISNUMBER(SEARCH("In scadenza",${col}2))`], priority: 2, style: { font: { bold: true, color: { argb: 'FF664D03' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: GIALLO_CH } } } }] }); }
    if (['Ore volontari', 'Formazione'].includes(f.nome) && !vuoto) {
      const t = ws.addRow(['TOTALE'].concat(f.colonne.slice(1).map((c, j) => (typeof f.righe[0][j + 1] === 'number' ? { formula: `SUM(${String.fromCharCode(66 + j)}2:${String.fromCharCode(66 + j)}${f.righe.length + 1})` } : null))));
      t.font = { bold: true }; t.eachCell({ includeEmpty: true }, (c, i) => { if (i > n) return; c.border = { top: { style: 'medium', color: { argb: NAVY } } }; if (i > 1) c.numFmt = '#,##0.0;-#,##0.0;"–"'; });
    }
    stampa(ws, 'landscape');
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
