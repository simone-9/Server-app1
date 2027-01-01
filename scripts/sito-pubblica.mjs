// Sito pubblico del gruppo: prepara i file del ramo «sito» (sito.json e foto/<id>.jpg) con quello che il modulo «Sito web» dell'app ha pubblicato.
//   moduli_dati/sito/config/pubblicato   json: il testo esatto del sito, con gli indirizzi delle foto (…/sito/foto/<id>.jpg)
//   moduli_dati/sito/foto/<id>           dati: la foto compressa dall'app (data:image/jpeg;base64,…)
// Uso: node scripts/sito-pubblica.mjs <cartella con il ramo attuale> <cartella da pubblicare>
// Letture: 1 documento se non è cambiato nulla; altrimenti anche le sole foto nuove. Le foto tolte non vengono ricopiate: il ramo ha sempre un solo commit,
// quindi spariscono. La cartella di uscita resta vuota se non c'è niente da fare. Gira dentro richieste-push.yml.
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { chiaveServizio, leggiDocumenti } from './push.mjs';

const RE_FOTO = /\/sito\/foto\/([A-Za-z0-9_-]{5,60})\.jpg$/;
export async function prepara(vecchia, nuova, leggi = leggiDocumenti) {
  const d = await leggi('moduli_dati/sito/config', ['pubblicato']), t = d && d[0] && String(d[0].campi.json || ''); if (!t) return 'niente da pubblicare';
  const s = JSON.parse(t); if (!s || !Array.isArray(s.notizie)) throw new Error('contenuto del sito non valido');
  let prima = null; try { prima = JSON.parse(readFileSync(join(vecchia, 'sito.json'), 'utf8')); } catch (e) {}
  if (prima && prima.aggiornatoIl === s.aggiornatoIl) return 'sito già aggiornato';
  const gruppi = [[s, 'foto'], ...s.notizie.map(n => [n, 'foto'])], tutte = gruppi.flatMap(([o, k]) => o[k] || []).concat(s.foto_gruppo || []), id = (f) => (RE_FOTO.exec(String((f && f.file) || '')) || [])[1];
  const ids = [...new Set(tutte.map(id).filter(Boolean))], ok = new Set(); mkdirSync(join(nuova, 'foto'), { recursive: true });
  const daLeggere = ids.filter(i => { const v = join(vecchia, 'foto', i + '.jpg'); if (!existsSync(v)) return true; copyFileSync(v, join(nuova, 'foto', i + '.jpg')); ok.add(i); return false; });
  for (let i = 0; i < daLeggere.length; i += 10) for (const f of await leggi('moduli_dati/sito/foto', daLeggere.slice(i, i + 10))) {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(f.campi.dati || '')), b = m && Buffer.from(m[1], 'base64');
    if (b && b[0] === 0xff && b[1] === 0xd8) { writeFileSync(join(nuova, 'foto', f.id + '.jpg'), b); ok.add(f.id); }
  }
  // una foto eliminata nel frattempo non lascia un riquadro vuoto
  const buona = (f) => ok.has(id(f)); gruppi.forEach(([o, k]) => { o[k] = (o[k] || []).filter(buona); }); if (s.foto_gruppo && !buona(s.foto_gruppo)) s.foto_gruppo = null;
  writeFileSync(join(nuova, 'sito.json'), JSON.stringify(s)); return `sito preparato: ${s.notizie.length} notizie, ${ok.size} foto (${daLeggere.length} nuove)`;
}
if (process.argv[1] && process.argv[1].endsWith('sito-pubblica.mjs')) {
  if (!chiaveServizio()) console.log('FIREBASE_SERVICE_ACCOUNT mancante: niente da fare.');
  else console.log(await prepara(process.argv[2], process.argv[3]));
}
