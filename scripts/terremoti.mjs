// Terremoti vicini a Curtarolo: legge il catalogo INGV (servizio FDSN «event», dati CC BY 4.0, fonte: INGV) e avvisa la sala.
// Gira su GitHub Actions (.github/workflows/terremoti.yml, ogni 5 minuti). Senza il segreto FIREBASE_SERVICE_ACCOUNT non fa nulla.
// REGOLA FERMA: l'app NON dichiara emergenze e NON chiama i volontari da sola. Qui parte solo una notifica che PROPONE; decide una persona.
// Avviso solo se l'evento e' entro il raggio (predefinito 20 km) E sopra la magnitudo minima (predefinita 2,5). Fasce:
//   1 = magnitudo minima..episodio  -> avviso alla sala
//   2 = da «episodio» (3,5)         -> in piu' propone episodio di attenzione, checklist e controllo strutture
//   3 = da «emergenza» (4,5)        -> in piu' propone di valutare emergenza e chiamata volontari (con conferma di una persona)
// Il primo dato INGV puo' essere sbagliato (es. «terremoto fantasma» di Latina, 17/02/2025): le fasce 2 e 3 aspettano il controllo successivo
// (circa 5 minuti) prima di avvisare; se l'evento viene rivisto o cancellato dal catalogo, parte un avviso di correzione.
// Impostazioni scritte dall'app (dashboard, solo Admin): impostazioni/terremoti. Eventi: terremoti_eventi/<id INGV>.
// Stato della fonte: impostazioni/terremoti_fonte. Modalita' PROVA (predefinita): avvisi solo a emailProva, se vuota agli Admin.
import { inviaPush, chiaveServizio, leggiCollezione, aggiornaCampi, leggiDocumenti, interrogaDa } from './push.mjs';

export const PREDEFINITI = { lat: 45.4817, lon: 11.85, raggioKm: 20, magMin: 2.5, magEpisodio: 3.5, magEmergenza: 4.5, prova: true, emailProva: '', soc: false, notte: true, fonteMin: 15, attivo: true };
const ATTESA_FASCE_ALTE_MS = 4 * 60000;     // fasce 2 e 3: si avvisa solo dopo averle riviste almeno un controllo dopo (esecuzioni a 5 minuti)
const FINESTRA_ORE = 24;                    // si chiedono all'INGV gli eventi delle ultime 24 ore (cosi' si vedono anche le revisioni)
const CANCELLATO_ENTRO_MS = 22 * 3600000;   // un evento avvisato e sparito dal catalogo entro 22 ore e' «cancellato»; oltre esce solo dalla finestra
const SALTO_MAGNITUDO = 0.5;                // aggiornamento solo se la magnitudo cambia di almeno 0,5

const num = (v, d, min, max) => { const t = v == null ? '' : String(v).replace(',', '.').trim(); const n = Number(t); return t !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const breve = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1).trim() + '…' : x; };
const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1).replace('.', ',');

// Impostazioni valide: valori fuori scala tornano ai predefiniti o ai limiti. Se mancano, parte la PROVA.
export function configurazione(raw) {
  const c = raw && typeof raw === 'object' ? raw : {}, P = PREDEFINITI;
  const out = {
    lat: num(c.lat, P.lat, -90, 90), lon: num(c.lon, P.lon, -180, 180), raggioKm: num(c.raggioKm, P.raggioKm, 1, 300),
    magMin: num(c.magMin, P.magMin, 0, 9), magEpisodio: num(c.magEpisodio, P.magEpisodio, 0, 9), magEmergenza: num(c.magEmergenza, P.magEmergenza, 0, 9),
    prova: c.prova === false ? false : true, emailProva: String(c.emailProva || ''), soc: c.soc === true, notte: c.notte === false ? false : true,
    fonteMin: num(c.fonteMin, P.fonteMin, 5, 240), attivo: c.attivo === false ? false : true
  };
  if (out.magEpisodio < out.magMin) out.magEpisodio = out.magMin;
  if (out.magEmergenza < out.magEpisodio) out.magEmergenza = out.magEpisodio;
  return out;
}

export function distanzaKm(lat1, lon1, lat2, lon2) {
  const R = 6371, r = (x) => x * Math.PI / 180, dLat = r(lat2 - lat1), dLon = r(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function fascia(mag, cfg) { return !(mag >= cfg.magMin) ? 0 : mag >= cfg.magEmergenza ? 3 : mag >= cfg.magEpisodio ? 2 : 1; }

// Risposta di testo del servizio INGV (colonne separate da «|», prima riga di intestazione che inizia con #). Le colonne si cercano per nome.
export function leggiTestoIngv(testo) {
  const righe = String(testo || '').split(/\r?\n/).filter((r) => r.trim());
  const h = righe.find((r) => r.startsWith('#')); if (!h) return [];
  const cols = h.replace(/^#/, '').split('|').map((x) => x.trim().toLowerCase());
  const i = (n) => cols.indexOf(n);
  const ix = { id: i('eventid'), t: i('time'), lat: i('latitude'), lon: i('longitude'), dep: i('depth/km'), mt: i('magtype'), m: i('magnitude'), luogo: i('eventlocationname'), tipo: i('eventtype') };
  if (ix.id < 0 || ix.t < 0 || ix.lat < 0 || ix.lon < 0 || ix.m < 0) throw new Error('Formato INGV non riconosciuto (colonne: ' + cols.join(',') + ')');
  const out = [];
  for (const r of righe) {
    if (r.startsWith('#')) continue;
    const p = r.split('|').map((x) => x.trim());
    const mag = Number(p[ix.m]), lat = Number(p[ix.lat]), lon = Number(p[ix.lon]), t = Date.parse(/Z|[+-]\d\d:?\d\d$/.test(p[ix.t]) ? p[ix.t] : p[ix.t] + 'Z');
    if (!p[ix.id] || !Number.isFinite(mag) || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(t)) continue;
    const tipo = ix.tipo >= 0 ? p[ix.tipo].toLowerCase() : 'earthquake';
    if (tipo && tipo !== 'earthquake') continue;   // esplosioni, cave ecc. non sono terremoti
    out.push({ id: p[ix.id], t, lat, lon, profondita: ix.dep >= 0 && p[ix.dep] !== '' ? Number(p[ix.dep]) : null, mag, magTipo: ix.mt >= 0 ? p[ix.mt] : '', luogo: ix.luogo >= 0 ? p[ix.luogo] : '' });
  }
  return out;
}

const oraIt = (t) => new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));

// Testo della notifica. tipo: 'nuovo' | 'rialzo' | 'ribasso' | 'cancellato'. Funzione pura.
export function messaggio(e, tipo, cfg) {
  const pre = cfg.prova ? 'PROVA · ' : '';
  const dist = `${Math.round(e.distanzaKm)} km`, mag = `M ${f1(e.mag)}`;
  const dati = `Ore ${oraIt(e.t)}, profondità ${e.profondita == null ? 'n.d.' : Math.round(e.profondita) + ' km'}${e.luogo ? ', ' + e.luogo : ''}.`;
  const fa = e.fascia;
  let titolo, testo, urgente = fa >= 2;
  if (tipo === 'cancellato') { titolo = `${pre}Terremoto cancellato dall'INGV (${mag})`; testo = `L'evento di ore ${oraIt(e.t)} a ${dist} non è più nel catalogo INGV: probabile errore del sistema automatico. Verifica su terremoti.ingv.it prima di agire.`; urgente = e.notificato >= 2; }
  else if (tipo === 'ribasso') { titolo = `${pre}Terremoto rivisto: ora ${mag} a ${dist}`; testo = `Prima ${f1(e.magNotificata)}. ${dati} Dato INGV rivisto.`; urgente = false; }
  else {
    titolo = `${pre}${tipo === 'rialzo' ? 'Terremoto rivisto in aumento' : 'Terremoto'} ${mag} a ${dist} da Curtarolo`;
    const prop = fa >= 3 ? ' Proposta: valuta emergenza e chiamata volontari (decide una persona).' : fa === 2 ? ' Proposta: apri un episodio di attenzione e controlla le strutture strategiche.' : '';
    testo = `${dati} Dato automatico INGV, può cambiare.${prop}`;
  }
  return { titolo: breve(titolo, 80), testo: breve(testo, 200), tag: `terremoto-${e.id}-${tipo}-${fa}`, icona: '🌍', urgente };
}

// Cuore delle decisioni. feed = eventi letti dall'INGV (gia' filtrati per tipo), salvati = { id: campi }, fonteOk = false se la lettura e' fallita.
// Ritorna { scritture: [{ id, campi }], avvisi: [{ e, tipo }] }. Funzione pura (nessuna rete).
// Lo stesso terremoto puo' arrivare da due fonti (INGV e la riserva EMSC) con id diversi: si riconosce dall'ora (entro 90 s) e dalla posizione (entro 40 km).
const GEMELLO_SEC = 90, GEMELLO_KM = 40;
export function trovaGemello(x, salvati) {
  for (const [id, s] of Object.entries(salvati)) {
    if (id === x.id || !s || s.duplicato || s.simulato) continue;
    const t = Date.parse(s.tempo); if (!Number.isFinite(t) || Math.abs(t - x.t) > GEMELLO_SEC * 1000) continue;
    if (!Number.isFinite(Number(s.lat)) || distanzaKm(Number(s.lat), Number(s.lon), x.lat, x.lon) > GEMELLO_KM) continue;
    return { id, s };
  }
  return null;
}

export function elabora(feed, salvati, cfg, ora, fonteOk = true) {
  const scritture = [], avvisi = [], visti = new Set();
  for (const x of feed) {
    const d = distanzaKm(cfg.lat, cfg.lon, x.lat, x.lon); if (d > cfg.raggioKm) continue;
    visti.add(x.id);
    const fonte = x.fonte === 'EMSC' ? 'EMSC' : 'INGV';
    if (salvati[x.id] && salvati[x.id].duplicato) continue;   // gia' sostituito dall'evento INGV corrispondente
    let s = salvati[x.id] || null, adottato = null;
    const gem = trovaGemello(x, salvati);
    if (gem) {
      if (fonte === 'EMSC') continue;   // la riserva non duplica un evento gia' noto (da INGV o da un altro giro EMSC)
      if (gem.s.fonte === 'EMSC') {     // l'INGV e' tornato: prende il posto dell'evento EMSC senza un secondo avviso
        adottato = gem.s; scritture.push({ id: gem.id, campi: { duplicato: true, sostituitoDa: x.id } });
        if (!s || !(Number(s.notificato) > 0)) s = Object.assign({}, s || {}, { notificato: gem.s.notificato, magNotificata: gem.s.magNotificata, primaVista: gem.s.primaVista });
      }
    }
    const fa = fascia(x.mag, cfg);
    const e = { id: x.id, fonte, t: x.t, mag: x.mag, magTipo: x.magTipo, profondita: x.profondita, lat: x.lat, lon: x.lon, luogo: x.luogo, distanzaKm: Math.round(d * 10) / 10, fascia: fa,
      notificato: s ? Number(s.notificato) || 0 : 0, magNotificata: s && Number.isFinite(Number(s.magNotificata)) ? Number(s.magNotificata) : null };
    const prima = s && s.primaVista ? Number(s.primaVista) : ora;
    let tipo = null;
    if (fa >= 1 && !e.notificato) { if (fa === 1 || ora - prima >= ATTESA_FASCE_ALTE_MS) tipo = 'nuovo'; }
    else if (e.notificato && (fa > e.notificato || (fa >= 1 && x.mag >= e.magNotificata + SALTO_MAGNITUDO))) tipo = 'rialzo';
    else if (e.notificato && (fa < e.notificato || x.mag <= e.magNotificata - SALTO_MAGNITUDO)) tipo = 'ribasso';
    const campi = { id: x.id, tempo: new Date(x.t).toISOString(), mag: x.mag, magTipo: x.magTipo, profondita: x.profondita, lat: x.lat, lon: x.lon, luogo: x.luogo, distanzaKm: e.distanzaKm, fascia: fa, primaVista: prima, ultimaVista: ora, annullato: false, simulato: false };
    campi.fonte = fonte;
    if (tipo) {
      avvisi.push({ e, tipo });
      Object.assign(campi, { notificato: fa, magNotificata: x.mag, ultimoAvviso: new Date(ora).toISOString(), ultimoTipo: tipo, prova: cfg.prova });
    } else if (adottato && e.notificato) {
      Object.assign(campi, { notificato: e.notificato, magNotificata: e.magNotificata, ultimoAvviso: adottato.ultimoAvviso || new Date(ora).toISOString(), ultimoTipo: adottato.ultimoTipo || 'nuovo', prova: adottato.prova === true });
    }
    scritture.push({ id: x.id, campi });
  }
  // eventi avvisati che l'INGV non riporta piu': cancellati dal catalogo (solo se la lettura e' andata bene e l'evento e' recente)
  if (fonteOk) for (const [id, s] of Object.entries(salvati)) {
    if (visti.has(id) || !s || s.simulato || s.annullato || s.duplicato || s.fonte === 'EMSC' || !(Number(s.notificato) > 0)) continue;   // gli eventi EMSC non hanno un «cancellato»: la riserva non e' il catalogo di riferimento
    const t = Date.parse(s.tempo); if (!Number.isFinite(t) || ora - t > CANCELLATO_ENTRO_MS) continue;
    const e = { id, t, mag: Number(s.mag), profondita: s.profondita, luogo: s.luogo, distanzaKm: Number(s.distanzaKm) || 0, fascia: Number(s.fascia) || 0, notificato: Number(s.notificato), magNotificata: Number(s.magNotificata) };
    avvisi.push({ e, tipo: 'cancellato' }); scritture.push({ id, campi: { annullato: true, ultimoAvviso: new Date(ora).toISOString(), ultimoTipo: 'cancellato' } });
  }
  return { scritture, avvisi };
}

// Stato della fonte: dopo fonteMin minuti di errori avvisa una volta l'Admin; quando torna avvisa che e' ripristinata. Funzione pura.
export function statoFonte(prec, ok, cfg, ora) {
  const p = prec || {}, out = { campi: {}, avviso: null };
  if (ok) {
    out.campi = { ultimoOk: new Date(ora).toISOString(), primoErrore: null, avvisato: false };
    if (p.avvisato) out.avviso = 'ripristinata';
  } else {
    const primo = p.primoErrore ? Date.parse(p.primoErrore) : ora;
    out.campi = { primoErrore: new Date(primo).toISOString(), ultimoErrore: new Date(ora).toISOString() };
    if (!p.avvisato && ora - primo >= cfg.fonteMin * 60000) { out.avviso = 'ferma'; out.campi.avvisato = true; }
  }
  return out;
}

export function indirizzi(cfg, ruoli, chi = 'sala') {
  const per = (ammessi) => ruoli.filter((r) => ammessi.includes(String((r.campi || {}).role || '').trim())).map((r) => String(r.id).toLowerCase());
  if (chi === 'admin') return per(['Admin']);
  if (cfg.prova) { const l = cfg.emailProva.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter((x) => x.includes('@')); return l.length ? l : per(['Admin']); }
  return per(cfg.soc ? ['Admin', 'Coordinatore', 'Operatore SOC'] : ['Admin', 'Coordinatore']);
}

export function urlIngv(cfg, ora, base = 'https://webservices.ingv.it/fdsnws/event/1/query') {
  const da = new Date(ora - FINESTRA_ORE * 3600000).toISOString().slice(0, 19);
  const q = new URLSearchParams({ format: 'text', starttime: da, lat: String(cfg.lat), lon: String(cfg.lon), maxradius: String(Math.min(5, (cfg.raggioKm * 1.15) / 111).toFixed(3)), orderby: 'time', limit: '200' });
  return base + '?' + q.toString();
}

export async function leggiIngv(cfg, ora, f = fetch) {
  const r = await f(urlIngv(cfg, ora), { headers: { 'user-agent': 'gestione-emergenze-monitor-terremoti', accept: 'text/plain' }, signal: AbortSignal.timeout(25000) });
  if (r.status === 204) return [];   // FDSN: nessun evento nel periodo
  if (!r.ok) throw new Error('INGV ha risposto ' + r.status);
  return leggiTestoIngv(await r.text());
}

// Riserva: EMSC-CSEM SeismicPortal (seismicportal.eu, licenza CC BY 4.0), stesso formato FDSN «text» dell'INGV. Si usa solo se l'INGV non risponde.
export const URL_EMSC = 'https://www.seismicportal.eu/fdsnws/event/1/query';
export async function leggiEmsc(cfg, ora, f = fetch) {
  const r = await f(urlIngv(cfg, ora, URL_EMSC), { headers: { 'user-agent': 'gestione-emergenze-monitor-terremoti', accept: 'text/plain' }, signal: AbortSignal.timeout(25000) });
  if (r.status === 204) return [];
  if (!r.ok) throw new Error('EMSC ha risposto ' + r.status);
  return leggiTestoIngv(await r.text()).map((x) => Object.assign({}, x, { id: 'emsc-' + String(x.id).replace(/[^A-Za-z0-9_-]/g, '_'), fonte: 'EMSC' }));
}
// Nel testo della notifica i dati EMSC non vanno spacciati per INGV.
export function conFonte(m, e) { return e && e.fonte === 'EMSC' ? Object.assign({}, m, { testo: breve(String(m.testo).replace(/INGV/g, 'EMSC-CSEM (riserva)'), 200) }) : m; }

export async function main(opz = {}) {
  const k = chiaveServizio(opz.env || process.env);
  if (!k) { console.log('::warning::Terremoti: avvisi NON attivi, manca il segreto FIREBASE_SERVICE_ACCOUNT'); return { saltato: true }; }
  const ora = opz.ora || Date.now();
  const impo = (await leggiDocumenti('impostazioni', ['terremoti', 'terremoti_fonte'], opz)) || [], doc = (id) => (impo.find((x) => x.id === id) || {}).campi || null;
  const cfg = configurazione(doc('terremoti'));
  if (!cfg.attivo) { console.log('Controllo terremoti spento dalle impostazioni.'); return { spento: true }; }
  let ruoli = null;   // si leggono solo se c'e' un avviso da mandare
  // solo gli eventi recenti: la finestra INGV e' di 24 ore, il doppio basta anche per revisioni e cancellazioni
  const salvati = Object.fromEntries(((await interrogaDa('terremoti_eventi', 'tempo', new Date(ora - 2 * FINESTRA_ORE * 3600000).toISOString(), opz)) || []).map((x) => [x.id, x.campi]));
  const precFonte = doc('terremoti_fonte');
  let feed = [], ok = true, riserva = false, okEmsc = null;
  try { feed = await (opz.leggi || leggiIngv)(cfg, ora, opz.fetch || fetch); } catch (e) {
    ok = false; console.log('::warning::Terremoti: fonte INGV non letta: ' + e.message);
    try { feed = await (opz.leggiEmsc || leggiEmsc)(cfg, ora, opz.fetch || fetch); riserva = true; okEmsc = true; console.log('Terremoti: in uso la riserva EMSC-CSEM.'); }
    catch (e2) { okEmsc = false; feed = []; console.log('::warning::Terremoti: riserva EMSC non letta: ' + e2.message); }
  }
  const r = elabora(feed, salvati, cfg, ora, ok);
  let inviati = 0;
  const spedisci = async (msg, chi) => {
    try { ruoli = ruoli || (await leggiCollezione('ruoli', opz)) || []; const x = await inviaPush(msg, Object.assign({}, opz, { soloEmail: indirizzi(cfg, ruoli, chi) })); console.log(`Push «${msg.titolo}»: ${x.inviati}/${x.dispositivi} dispositivi`); return true; }
    catch (e) { console.log('::error::Push terremoti non inviata: ' + e.message); return false; }
  };
  for (const a of r.avvisi) {
    const m = conFonte(messaggio(Object.assign({}, a.e, { fascia: a.e.fascia }), a.tipo, cfg), a.e);
    if (cfg.notte === false) m.urgente = false;
    if (await spedisci(m, 'sala')) inviati++;
    else { const w = r.scritture.find((s) => s.id === a.e.id); if (w) { delete w.campi.notificato; delete w.campi.magNotificata; if (a.tipo === 'cancellato') delete w.campi.annullato; } }   // si riprova al prossimo controllo
  }
  for (const w of r.scritture) await aggiornaCampi('terremoti_eventi', w.id, w.campi, opz);
  const sf = statoFonte(precFonte, ok, cfg, ora);
  if (sf.avviso === 'ferma') await spedisci(riserva
    ? { titolo: 'Terremoti: INGV non risponde, in uso la riserva EMSC', testo: `L'INGV non risponde da oltre ${cfg.fonteMin} minuti: gli avvisi arrivano dalla riserva EMSC-CSEM, meno controllata. Controlla su terremoti.ingv.it.`, tag: 'terremoto-fonte-riserva', icona: '⚠️', urgente: false }
    : { titolo: 'Monitor terremoti fermo', testo: `L'INGV non risponde da oltre ${cfg.fonteMin} minuti${okEmsc === false ? ' e nemmeno la riserva EMSC' : ''}: gli avvisi terremoto non sono affidabili. Controlla su terremoti.ingv.it.`, tag: 'terremoto-fonte-ferma', icona: '⚠️', urgente: false }, 'admin');
  if (sf.avviso === 'ripristinata') await spedisci({ titolo: 'Monitor terremoti di nuovo attivo', testo: 'La lettura dei dati INGV è ripresa.', tag: 'terremoto-fonte-ok', icona: '✅', urgente: false }, 'admin');
  const campiFonte = Object.assign({}, sf.campi, { riserva });
  if (okEmsc === true) campiFonte.ultimoOkEmsc = new Date(ora).toISOString(); else if (okEmsc === false) campiFonte.ultimoErroreEmsc = new Date(ora).toISOString();
  await aggiornaCampi('impostazioni', 'terremoti_fonte', campiFonte, opz);
  console.log(`Eventi nel raggio: ${r.scritture.length}, avvisi: ${r.avvisi.length}, inviati: ${inviati}, fonte ${ok ? 'ok' : (riserva ? 'INGV NON letta, in uso EMSC' : 'NON letta')}${cfg.prova ? ' (modalità PROVA)' : ''}.`);
  return { ok, avvisi: r.avvisi.length, inviati };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  if (process.argv[2] === 'prova') {   // messaggio di prova ai destinatari della modalita' prova
    const cfg = configurazione(((await leggiDocumenti('impostazioni', ['terremoti'])) || [])[0]?.campi);
    const ruoli = (await leggiCollezione('ruoli')) || [];
    const x = await inviaPush({ titolo: 'PROVA · Terremoto M 3,0 a 10 km da Curtarolo', testo: 'Messaggio di prova del monitor terremoti. Nessun evento reale.', tag: 'terremoto-prova', icona: '🌍' }, { soloEmail: indirizzi(Object.assign({}, cfg, { prova: true }), ruoli) });
    console.log('Prova inviata: ' + JSON.stringify(x));
  } else await main();
}
