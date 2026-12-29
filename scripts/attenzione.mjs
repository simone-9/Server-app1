// Episodio di attenzione (preallarme): incrocia allerta CFD, livelli del Brenta, velocita' di salita e pioggia e PROPONE al coordinatore di
// verificare le procedure di preallarme. Gira su GitHub Actions (.github/workflows/attenzione.yml, ogni 10 minuti, dopo l'idrometria).
// REGOLA FERMA: l'app NON dichiara emergenze, NON chiama i volontari e NON sostituisce le allerte ufficiali. Qui si apre solo un
// «episodio di attenzione» (Firestore: episodi_attenzione/<id>) e parte una notifica; decide una persona.
// Indicatori (4 tipi): cfd (allerta CFD oggi/domani), livello (sopra Guardia scelta), salita (cm/h), pioggia (mm in 3 ore).
// Anti falso allarme: servono >= indicatoriMin TIPI diversi accesi per controlliApri controlli di fila (predefinito 3 = circa 30 minuti);
// l'episodio rientra dopo controlliChiudi controlli di fila sotto (6 = circa un'ora); isteresi sui singoli indicatori; una fonte ferma o con
// valori impossibili NON conta come indicatore acceso e blocca i contatori (non apre e non chiude); dopo una chiusura manuale c'e' una pausa.
// Impostazioni scritte dall'app (solo Admin): impostazioni/attenzione. Stato per l'app: impostazioni/attenzione_stato. Modalita' PROVA
// (predefinita): avvisi solo a emailProva, se vuota agli Admin.
import { inviaPush, chiaveServizio, leggiCollezione, aggiornaCampi, leggiDocumenti } from './push.mjs';
import { indirizzi } from './terremoti.mjs';

export const PREDEFINITI = {
  attivo: true, prova: true, emailProva: '', soc: false, notte: true,
  stazioni: ['300005751', '300005777', '300006028', '300005949'],   // Barzizza, Limena, Enego, Ponte Filippini (Grigno)
  guardia: 1,            // livello (sopra Guardia N) che accende l'indicatore «livello»: 1, 2 o 3
  salitaCmH: 15, salitaLivelloMin: 1.0,   // salita: cm/h in 60 minuti e livello minimo (m) sotto il quale i rialzi non contano (rilasci delle centrali)
  pioggiaMm3h: 15,       // millimetri in 3 ore su almeno un pluviometro
  cfdMin: 'GIALLA',      // livello CFD che accende l'indicatore: GIALLA, ARANCIONE o ROSSA
  indicatoriMin: 2, controlliApri: 3, controlliChiudi: 6, pausaOre: 3,
  fonteMin: 90           // minuti senza dati nuovi oltre i quali una fonte e' «ferma»
};
const RANGO = { VERDE: 0, GIALLA: 1, ARANCIONE: 2, ROSSA: 3 };
const NOMI = { cfd: 'allerta CFD', livello: 'livello del fiume', salita: 'salita rapida', pioggia: 'pioggia intensa' };
const SALTO_MAX_M = 1.0;   // una variazione di oltre 1 m tra due letture vicine (10-15 minuti) e' un dato sospetto

const num = (v, d, min, max) => { const t = v == null ? '' : String(v).replace(',', '.').trim(); const n = Number(t); return t !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1).replace('.', ',');
const breve = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1).trim() + '…' : x; };
const iso = (t) => new Date(t).toISOString();

// Impostazioni valide: valori fuori scala tornano ai predefiniti o ai limiti. Se mancano parte la PROVA.
export function configurazione(raw) {
  const c = raw && typeof raw === 'object' ? raw : {}, P = PREDEFINITI;
  const st = Array.isArray(c.stazioni) ? c.stazioni.map(String).filter(Boolean) : String(c.stazioni || '').split(/[\s,;]+/).filter(Boolean);
  return {
    attivo: c.attivo === false ? false : true, prova: c.prova === false ? false : true, emailProva: String(c.emailProva || ''), soc: c.soc === true, notte: c.notte === false ? false : true,
    stazioni: st.length ? st : P.stazioni.slice(), guardia: Math.round(num(c.guardia, P.guardia, 1, 3)),
    salitaCmH: num(c.salitaCmH, P.salitaCmH, 1, 500), salitaLivelloMin: num(c.salitaLivelloMin, P.salitaLivelloMin, -5, 20), pioggiaMm3h: num(c.pioggiaMm3h, P.pioggiaMm3h, 1, 500),
    cfdMin: RANGO[String(c.cfdMin || '').toUpperCase()] >= 1 ? String(c.cfdMin).toUpperCase() : P.cfdMin,
    indicatoriMin: Math.round(num(c.indicatoriMin, P.indicatoriMin, 1, 4)), controlliApri: Math.round(num(c.controlliApri, P.controlliApri, 1, 12)),
    controlliChiudi: Math.round(num(c.controlliChiudi, P.controlliChiudi, 1, 48)), pausaOre: num(c.pausaOre, P.pausaOre, 0, 48), fonteMin: num(c.fonteMin, P.fonteMin, 15, 720)
  };
}

const serie = (s) => (s && Array.isArray(s.dati) ? s.dati.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) : []);

// Variazione in cm/h su circa 60 minuti (punto piu' vicino a 60 minuti prima, tra 45 e 75). Conta solo se negli ultimi 30 minuti non e' gia' sceso.
export function velocitaSalita(dati) {
  if (dati.length < 3) return null;
  const u = dati[dati.length - 1], vicino = (min) => dati.filter((p) => Math.abs((u[0] - p[0]) / 60000 - min) <= 15).sort((a, b) => Math.abs((u[0] - a[0]) / 60000 - min) - Math.abs((u[0] - b[0]) / 60000 - min))[0];
  const p60 = vicino(60), p30 = vicino(30);
  if (!p60 || p60[0] === u[0] || (u[0] - p60[0]) / 60000 < 45) return null;
  const ore = (u[0] - p60[0]) / 3600000, cmh = ((u[1] - p60[1]) * 100) / ore;
  return { cmh: Math.round(cmh * 10) / 10, scendeOra: !!p30 && u[1] < p30[1] - 0.005 };
}

// Dato sospetto: livello impossibile o salto di oltre 1 m tra due letture di fila nelle ultime 3 ore.
export function anomalia(dati) {
  if (!dati.length) return null;
  const u = dati[dati.length - 1];
  if (u[1] < -3 || u[1] > 20) return `livello impossibile (${f1(u[1])} m)`;
  const da = u[0] - 3 * 3600000, r = dati.filter((p) => p[0] >= da);
  for (let i = 1; i < r.length; i++) if (Math.abs(r[i][1] - r[i - 1][1]) > SALTO_MAX_M) return `salto di ${f1(Math.abs(r[i][1] - r[i - 1][1]))} m tra due letture`;
  return null;
}

// Pioggia in 3 ore: ARPAV (pl) e' cumulata dalla mezzanotte (somma degli aumenti, un calo = nuova giornata); Osservatorio (os.pioggia) e' a intervalli.
export function pioggia3h(idro, ora) {
  const da = ora - 3 * 3600000, out = [];
  for (const [id, s] of Object.entries((idro && idro.pl) || {})) {
    const d = serie(s); if (d.length < 2) continue;
    let mm = 0; for (let i = 1; i < d.length; i++) if (d[i][0] > da && d[i][0] <= ora) mm += d[i][1] >= d[i - 1][1] ? d[i][1] - d[i - 1][1] : d[i][1];
    out.push({ id, nome: s.nome || id, mm: Math.round(mm * 10) / 10, ultimo: d[d.length - 1][0] });
  }
  for (const [id, s] of Object.entries((idro && idro.os && idro.os.pioggia) || {})) {
    const d = serie(s); if (!d.length) continue;
    const mm = d.filter((p) => p[0] > da && p[0] <= ora).reduce((a, p) => a + p[1], 0);
    out.push({ id: 'os-' + id, nome: s.nome || id, mm: Math.round(mm * 10) / 10, ultimo: d[d.length - 1][0] });
  }
  return out;
}

// Allerta CFD per oggi e domani (ultimo documento per data scritto dal monitor). Ritorna { rango, testo, ultimoDoc } o null se non ci sono dati.
export function allertaCfd(righe, ora) {
  const dmy = (t) => { const p = Object.fromEntries(new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(t)).map((x) => [x.type, x.value])); return `${+p.day}/${+p.month}/${p.year}`; };
  const norm = (s) => { const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${+m[1]}/${+m[2]}/${m[3]}` : ''; };
  const tutte = (righe || []).map((r) => r.campi || {}).filter((c) => c.fonte && RANGO[c.livello] != null);
  if (!tutte.length) return null;
  const ultimoDoc = Math.max(...tutte.map((c) => Date.parse(c.timestamp)).filter(Number.isFinite), 0);
  let rango = 0, testo = 'verde';
  for (const [data, q] of [[dmy(ora), 'oggi'], [dmy(ora + 86400000), 'domani']]) {
    const u = tutte.filter((c) => norm(c.data) === data).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))[0];
    if (u && RANGO[u.livello] > rango) { rango = RANGO[u.livello]; testo = `${u.livello.toLowerCase()} ${q}`; }
  }
  return { rango, testo, ultimoDoc };
}

// Valutazione pura: nessuna rete, nessuna scrittura. prec = indicatori accesi al controllo precedente (per l'isteresi).
// Ritorna { indicatori: {tipo: {acceso, righe[]}}, stazioni[], fonti: {chiave: {ok, riga}} }
export function valuta(idro, cfdRighe, cfg, ora, prec = {}) {
  const acc = prec.acc || {}, nuovo = {}, ind = { cfd: { acceso: false, righe: [] }, livello: { acceso: false, righe: [] }, salita: { acceso: false, righe: [] }, pioggia: { acceso: false, righe: [] } };
  const fonti = {}, stazioni = [], vecchio = cfg.fonteMin * 60000;
  const fIdro = idro && idro.st ? null : 'idro.json non letto';
  const ageIdro = idro && idro.aggiornato ? ora - Date.parse(idro.aggiornato) : Infinity;
  fonti.idro = fIdro ? { ok: false, riga: fIdro } : ageIdro > vecchio ? { ok: false, riga: `idro.json non aggiornato da ${Math.round(ageIdro / 60000)} minuti (il lavoro «Idrometria Brenta» è fermo?)` } : { ok: true, riga: 'idro.json aggiornato' };
  // livelli e salita
  for (const id of cfg.stazioni) {
    const s = idro && idro.st && idro.st[id];
    if (!s) { fonti['st:' + id] = { ok: false, riga: `stazione ${id} assente da idro.json` }; stazioni.push({ id, nome: id, stato: 'assente' }); continue; }
    const d = serie(s), nome = s.nome || id;
    const u = d[d.length - 1];
    const eta = u ? ora - u[0] : Infinity, an = anomalia(d);
    if (!u || eta > vecchio) { fonti['st:' + id] = { ok: false, riga: `${nome}: nessun dato nuovo da ${u ? Math.round(eta / 60000) + ' minuti' : 'sempre'}` }; stazioni.push({ id, nome, stato: 'ferma', ultimo: u ? u[0] : null }); continue; }
    if (an) { fonti['st:' + id] = { ok: false, riga: `${nome}: dato sospetto, ${an}` }; stazioni.push({ id, nome, stato: 'anomala', livello: u[1], ultimo: u[0] }); continue; }
    fonti['st:' + id] = { ok: true, riga: nome };
    const st = { id, nome, stato: 'ok', livello: u[1], ultimo: u[0] };
    const g = Array.isArray(s.g) ? s.g[cfg.guardia - 1] : null;
    if (Number.isFinite(g)) {
      const k = 'livello:' + id, soglia = acc[k] ? g - 0.05 : g;   // isteresi 5 cm
      if (u[1] >= soglia) { nuovo[k] = true; ind.livello.acceso = true; ind.livello.righe.push(`${nome}: ${f1(u[1])} m (Guardia ${cfg.guardia} = ${f1(g)} m)`); }
      st.guardia = g;
    }
    const v = velocitaSalita(d);
    if (v) {
      const k = 'salita:' + id, soglia = acc[k] ? cfg.salitaCmH * 0.6 : cfg.salitaCmH;   // isteresi: resta acceso finche' non scende sotto il 60%
      st.salitaCmH = v.cmh;
      if (v.cmh >= soglia && u[1] >= cfg.salitaLivelloMin && !v.scendeOra) { nuovo[k] = true; ind.salita.acceso = true; ind.salita.righe.push(`${nome}: +${Math.round(v.cmh)} cm/h (livello ${f1(u[1])} m)`); }
    }
    stazioni.push(st);
  }
  // pioggia
  const pl = pioggia3h(idro, ora).filter((p) => ora - p.ultimo <= vecchio);
  for (const p of pl) {
    const k = 'pioggia:' + p.id, soglia = acc[k] ? cfg.pioggiaMm3h * 0.6 : cfg.pioggiaMm3h;
    if (p.mm >= soglia) { nuovo[k] = true; ind.pioggia.acceso = true; ind.pioggia.righe.push(`${p.nome}: ${f1(p.mm)} mm in 3 ore`); }
  }
  const maxPl = pl.slice().sort((a, b) => b.mm - a.mm)[0];
  fonti.pioggia = pl.length ? { ok: true, riga: `${pl.length} pluviometri letti` } : { ok: false, riga: 'nessun pluviometro con dati recenti' };
  // CFD
  const c = allertaCfd(cfdRighe, ora);
  if (!c) fonti.cfd = { ok: false, riga: 'nessuna allerta CFD letta in Firestore' };
  else if (ora - c.ultimoDoc > 48 * 3600000) fonti.cfd = { ok: false, riga: `ultima allerta CFD letta ${Math.round((ora - c.ultimoDoc) / 3600000)} ore fa` };
  else {
    fonti.cfd = { ok: true, riga: 'allerte CFD recenti' };
    if (c.rango >= RANGO[cfg.cfdMin]) { ind.cfd.acceso = true; ind.cfd.righe.push(`Allerta CFD ${c.testo}`); nuovo.cfd = true; }
  }
  return { indicatori: ind, stazioni, fonti, acc: nuovo, cfdTesto: c ? c.testo : null, pioggiaMax: maxPl ? { nome: maxPl.nome, mm: maxPl.mm } : null };
}

// Una fonte ferma o sospetta non fa mai contare il suo indicatore (lo si toglie in valuta). I contatori di apertura/chiusura si fermano solo
// se manca la base di tutto: idro.json non aggiornato oppure nessuna stazione affidabile. Una sola stazione ferma non blocca il resto.
export function tipiAccesi(v) { return Object.keys(v.indicatori).filter((k) => v.indicatori[k].acceso); }
export function fontiAffidabili(v) { const st = Object.entries(v.fonti).filter(([k]) => k.startsWith('st:')); return v.fonti.idro.ok && st.some(([, f]) => f.ok); }

const idEpisodio = (ora) => 'att-' + iso(ora).replace(/[-:.]/g, '').slice(0, 15);
const riassunto = (v) => tipiAccesi(v).flatMap((k) => v.indicatori[k].righe);

export function messaggio(tipo, ep, cfg) {
  const pre = cfg.prova ? 'PROVA · ' : '';
  const righe = (ep.riassunto || []).slice(0, 3).join('; ');
  let titolo, testo, urgente = false;
  if (tipo === 'apertura') { titolo = `${pre}Episodio di attenzione: ${ep.tipi.length} indicatori accesi`; testo = `${righe}. Verifica le procedure di preallarme. Non è un'emergenza dichiarata.`; }
  else if (tipo === 'aggravamento') { titolo = `${pre}Episodio di attenzione: ora ${ep.tipi.length} indicatori`; testo = `${righe}. Valuta se avviare il preallarme (decide una persona).`; urgente = true; }
  else if (tipo === 'rientro') { titolo = `${pre}Episodio di attenzione rientrato`; testo = `Gli indicatori sono scesi da circa ${Math.round(cfg.controlliChiudi * 10 / 60)} ora. Resta il riepilogo nell'app: chiudilo quando vuoi.`; }
  else if (tipo === 'fonte') { titolo = `${pre}Fonte dati non affidabile`; testo = `${ep.riga}. Questo indicatore non conta finché la fonte non torna regolare.`; }
  else { titolo = `${pre}Fonte dati di nuovo regolare`; testo = ep.riga; }
  return { titolo: breve(titolo, 80), testo: breve(testo, 200), tag: `attenzione-${ep.id || 'fonti'}-${tipo}`, icona: tipo === 'fonte' ? '⚠️' : tipo === 'ripristino' ? '✅' : '👀', urgente };
}

// Decisioni. stato = impostazioni/attenzione_stato precedente, episodi = { id: campi } letti da Firestore.
// Ritorna { stato, episodi: [{id, campi}], avvisi: [{tipo, chi, ep}] }. Funzione pura.
export function decidi(v, stato, episodi, cfg, ora) {
  const s = stato || {}, out = { stato: {}, episodi: [], avvisi: [] };
  const tipi = tipiAccesi(v), n = tipi.length, ok = fontiAffidabili(v);
  const aperto = s.episodioAperto && episodi[s.episodioAperto] && episodi[s.episodioAperto].stato === 'aperto' ? s.episodioAperto : null;
  let su = Number(s.consecutiviSu) || 0, giu = Number(s.consecutiviGiu) || 0, apertoId = aperto;
  // stato delle fonti: un avviso agli Admin quando una fonte diventa ferma/sospetta, uno quando torna regolare
  const fonti = {};
  for (const [k, f] of Object.entries(v.fonti)) {
    const p = (s.fonti || {})[k] || {};
    const base = { ok: f.ok, riga: f.riga, dal: f.ok ? null : (p.ok === false && p.dal ? p.dal : iso(ora)), avvisato: f.ok ? false : !!p.avvisato };
    if (!f.ok && !p.avvisato && p.ok === false) { base.avvisato = true; out.avvisi.push({ tipo: 'fonte', chi: 'admin', ep: { riga: f.riga } }); }   // al secondo controllo di fila (~10 minuti), non al primo
    if (f.ok && p.avvisato) out.avvisi.push({ tipo: 'ripristino', chi: 'admin', ep: { riga: 'Fonte di nuovo regolare: ' + (p.riga || k) } });
    fonti[k] = base;
  }
  if (ok) {
    if (apertoId) {
      su = 0; giu = n >= cfg.indicatoriMin ? 0 : giu + 1;
      const ep = episodi[apertoId];
      const campi = { indicatori: tipi, riassunto: riassunto(v), nIndicatori: n, ultimoControllo: iso(ora), max: Math.max(Number(ep.max) || 0, n) };
      if (n >= 3 && !ep.aggravato) { campi.aggravato = true; out.avvisi.push({ tipo: 'aggravamento', chi: 'sala', ep: { id: apertoId, tipi, riassunto: campi.riassunto } }); }
      if (giu >= cfg.controlliChiudi) { Object.assign(campi, { stato: 'rientrato', fine: iso(ora) }); apertoId = null; giu = 0; out.avvisi.push({ tipo: 'rientro', chi: 'sala', ep: { id: ep.id || s.episodioAperto, tipi: [], riassunto: [] } }); }
      out.episodi.push({ id: s.episodioAperto, campi });
    } else {
      giu = 0;
      // pausa dopo una chiusura manuale: si riapre prima solo con almeno 3 indicatori
      const chiusi = Object.values(episodi).filter((e) => e.stato === 'chiuso' && Date.parse(e.chiusoTs || e.fine) > ora - cfg.pausaOre * 3600000);
      const inPausa = chiusi.length > 0 && n < 3;
      su = n >= cfg.indicatoriMin && !inPausa ? su + 1 : 0;
      if (su >= cfg.controlliApri) {
        const id = idEpisodio(ora), r = riassunto(v);
        out.episodi.push({ id, campi: { id, stato: 'aperto', inizio: iso(ora), indicatori: tipi, riassunto: r, nIndicatori: n, max: n, prova: cfg.prova, ultimoControllo: iso(ora), aggravato: n >= 3 } });
        out.avvisi.push({ tipo: 'apertura', chi: 'sala', ep: { id, tipi, riassunto: r } });
        apertoId = id; su = 0; giu = 0;
      }
    }
  }
  out.stato = {
    ultimoControllo: iso(ora), episodioAperto: apertoId || null, consecutiviSu: su, consecutiviGiu: giu, bloccato: !ok, nIndicatori: n, tipiAccesi: tipi,
    indicatori: Object.fromEntries(Object.entries(v.indicatori).map(([k, x]) => [k, { acceso: x.acceso, righe: x.righe }])),
    stazioni: v.stazioni, fonti, acc: v.acc, cfd: v.cfdTesto, pioggiaMax: v.pioggiaMax, prova: cfg.prova
  };
  return out;
}

async function leggiIdro(f = fetch, env = process.env) {
  if (env.IDRO_JSON) { const { readFileSync } = await import('node:fs'); return JSON.parse(readFileSync(env.IDRO_JSON, 'utf8')); }
  const r = await f('https://raw.githubusercontent.com/' + (env.GITHUB_REPOSITORY || 'simone-9/Server-app1') + '/data/idro.json', { signal: AbortSignal.timeout(25000), headers: { 'cache-control': 'no-cache' } });
  if (!r.ok) throw new Error('idro.json: HTTP ' + r.status);
  return r.json();
}

export async function main(opz = {}) {
  const env = opz.env || process.env;
  if (!chiaveServizio(env)) { console.log('::warning::Attenzione: episodi NON attivi, manca il segreto FIREBASE_SERVICE_ACCOUNT'); return { saltato: true }; }
  const ora = opz.ora || Date.now();
  const impo = (await leggiDocumenti('impostazioni', ['attenzione', 'attenzione_stato'], opz)) || [], doc = (id) => (impo.find((x) => x.id === id) || {}).campi || null;
  const cfg = configurazione(doc('attenzione'));
  if (!cfg.attivo) { console.log('Episodio di attenzione spento dalle impostazioni.'); return { spento: true }; }
  let ruoli = null;   // si leggono solo se c'e' un avviso da mandare
  let idro = null;
  try { idro = await (opz.leggiIdro || leggiIdro)(opz.fetch || fetch, env); } catch (e) { console.log('::warning::Attenzione: idro.json non letto: ' + e.message); }
  let cfd = null;
  try { cfd = (await leggiCollezione('allerte_cfd_veneto', opz)) || []; } catch (e) { console.log('::warning::Attenzione: allerte CFD non lette: ' + e.message); }
  const episodi = Object.fromEntries(((await leggiCollezione('episodi_attenzione', opz)) || []).map((x) => [x.id, x.campi]));
  const stPrec = doc('attenzione_stato') || {};
  const v = valuta(idro, cfd, cfg, ora, { acc: stPrec.acc });
  if (cfd === null) v.fonti.cfd = { ok: false, riga: 'allerte CFD non lette da Firestore' };
  const r = decidi(v, stPrec, episodi, cfg, ora);
  let inviati = 0;
  for (const a of r.avvisi) {
    const m = messaggio(a.tipo, a.ep, cfg); if (cfg.notte === false) m.urgente = false;
    try { ruoli = ruoli || (await leggiCollezione('ruoli', opz)) || []; const x = await inviaPush(m, Object.assign({}, opz, { soloEmail: indirizzi(cfg, ruoli, a.chi) })); console.log(`Push «${m.titolo}»: ${x.inviati}/${x.dispositivi} dispositivi`); inviati++; }
    catch (e) { console.log('::error::Push attenzione non inviata: ' + e.message); }
  }
  for (const e of r.episodi) await aggiornaCampi('episodi_attenzione', e.id, e.campi, opz);
  await aggiornaCampi('impostazioni', 'attenzione_stato', r.stato, opz);
  console.log(`Indicatori accesi: ${r.stato.tipiAccesi.map((k) => NOMI[k]).join(', ') || 'nessuno'}; controlli di fila ${r.stato.consecutiviSu}/${cfg.controlliApri}; episodio ${r.stato.episodioAperto || 'nessuno'}; avvisi ${r.avvisi.length} (inviati ${inviati})${r.stato.bloccato ? '; FONTI NON AFFIDABILI, contatori fermi' : ''}${cfg.prova ? ' (modalità PROVA)' : ''}.`);
  return { avvisi: r.avvisi.length, stato: r.stato };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  if (process.argv[2] === 'prova') {   // messaggio di prova ai destinatari della modalita' prova
    const cfg = configurazione(((await leggiDocumenti('impostazioni', ['attenzione'])) || [])[0]?.campi);
    const ruoli = (await leggiCollezione('ruoli')) || [];
    const x = await inviaPush({ titolo: 'PROVA · Episodio di attenzione: 2 indicatori accesi', testo: 'Messaggio di prova. Nessun episodio reale, nessuna emergenza.', tag: 'attenzione-prova', icona: '👀' }, { soloEmail: indirizzi(Object.assign({}, cfg, { prova: true }), ruoli) });
    console.log('Prova inviata: ' + JSON.stringify(x));
  } else await main();
}
