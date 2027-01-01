// Worker "sito-pc" — notizie e foto del sito pubblico del gruppo (Workers KV, archivio usato solo dal sito)
// Binding richiesto:   SITO  -> archivio KV «sito-pc»
// Variabile richiesta: FIREBASE_PROJECT_ID
// Variabile facoltativa: ALLOWED_ORIGINS  indirizzi dell'app separati da virgola
//
//   GET  /sito.json            PUBBLICO: contenuto del sito
//   GET  /foto/<id>.jpg        PUBBLICO: foto grande        GET /mini/<id>.jpg  anteprima
//   POST /foto                 { dati, mini } (data:image/jpeg;base64,...) -> { k }.  Serve il permesso del modulo «Sito web»
//   POST /pubblica             { sito, elimina: [id] }: mette online «sito» e cancella le foto tolte.  Serve il livello «scrivi»
// Chi può fare cosa lo decidono le regole Firestore: il token dell'utente legge moduli_dati/sito/config/pubblicato (permesso del modulo); quel documento lo
// scrive solo chi ha «scrivi» e contiene l'impronta SHA-256 del testo da pubblicare, che qui deve coincidere. Nessuna foto e nessuna notizia pubblicata passa da Firestore.
const ORIGINI_DEFAULT = ['https://pccurtarolo.gestionemergenzecurtarolo.workers.dev', 'https://gestione-cantieri-temporanei.web.app', 'https://gestione-cantieri-temporanei.firebaseapp.com'];
const FOTO_MAX = 1.5e6, MINI_MAX = 120000, SITO_MAX = 2e6, RE_ID = /^[0-9a-f-]{36}$/, RE_URL = /^\/(foto|mini)\/([0-9a-f-]{36})\.jpg$/;
const PUB = { 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' };

function cors(req, env) {
  const o = req.headers.get('Origin') || '', l = String(env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  return (l.length ? l : ORIGINI_DEFAULT).includes(o.toLowerCase()) ? { 'Access-Control-Allow-Origin': o, 'Vary': 'Origin', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '86400' } : null;
}
const json = (o, stato, h) => new Response(JSON.stringify(o), { status: stato, headers: { ...h, 'Content-Type': 'application/json; charset=utf-8' } });

// ---- accesso Firebase (token ID, firma RS256 con le chiavi pubbliche di Google) ----
function b64u(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
async function verificaToken(token, env) {
  const p = String(token || '').split('.'); if (p.length !== 3) throw new Error('token');
  const head = JSON.parse(new TextDecoder().decode(b64u(p[0]))), cl = JSON.parse(new TextDecoder().decode(b64u(p[1])));
  if (head.alg !== 'RS256') throw new Error('alg');
  const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com', { cf: { cacheTtl: 3600, cacheEverything: true } });
  const jwk = ((await r.json()).keys || []).find(k => k.kid === head.kid); if (!jwk) throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(p[2]), new TextEncoder().encode(p[0] + '.' + p[1]));
  const pid = env.FIREBASE_PROJECT_ID, now = Math.floor(Date.now() / 1000);
  if (!ok || cl.aud !== pid || cl.iss !== 'https://securetoken.google.com/' + pid || !cl.sub || cl.exp < now || cl.iat > now + 300 || !cl.email) throw new Error('claims');
}
// 200 o 404 (mai pubblicato) = l'utente ha il permesso del modulo; 403 = non ce l'ha, o il modulo è spento
async function permesso(token, env) {
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/moduli_dati/sito/config/pubblicato`, { headers: { Authorization: 'Bearer ' + token } });
  const f = r.ok ? ((await r.json()).fields || {}) : {}; return { ok: r.ok || r.status === 404, stato: r.status, impronta: (f.impronta && f.impronta.stringValue) || '' };
}
function jpeg(t, max) { const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(t || '')); if (!m || m[1].length > max * 4 / 3 + 4) return null; let b; try { b = b64u(m[1]); } catch (e) { return null; } return b[0] === 0xff && b[1] === 0xd8 ? b : null; }

export default {
  async fetch(req, env) {
    const url = new URL(req.url), h = cors(req, env);
    if (!env.SITO || !env.FIREBASE_PROJECT_ID) return json({ errore: 'configurazione incompleta' }, 500, PUB);
    if (req.method === 'GET') {
      // il testo si aggiorna in meno di un minuto; una foto non cambia mai, ma resta nel browser al massimo un giorno, così una foto tolta sparisce
      if (url.pathname === '/sito.json') { const t = await env.SITO.get('sito.json'); return t ? new Response(t, { headers: { ...PUB, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=20' } }) : json({ errore: 'non ancora pubblicato' }, 404, PUB); }
      const m = RE_URL.exec(url.pathname), b = m && await env.SITO.get(m[1] + '/' + m[2], { type: 'arrayBuffer' });
      return b ? new Response(b, { headers: { ...PUB, 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } }) : json({ errore: 'non trovato' }, 404, PUB);
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: h ? 204 : 403, headers: h || {} });
    if (!h) return new Response('Origine non consentita', { status: 403 });
    if (req.method !== 'POST' || !['/foto', '/pubblica'].includes(url.pathname)) return json({ errore: 'percorso non valido' }, 404, h);
    const tk = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    try { await verificaToken(tk, env); } catch (e) { return json({ errore: 'accesso non valido' }, 401, h); }
    const p = await permesso(tk, env); if (!p.ok) return p.stato === 403 ? json({ errore: 'non hai il permesso del modulo Sito web' }, 403, h) : json({ errore: 'controllo dei permessi non riuscito, riprova tra poco' }, 503, h);
    if (Number(req.headers.get('Content-Length') || 0) > 2.4e6) return json({ errore: 'contenuto troppo grande' }, 413, h);
    const testo = await req.text(); let o = null; try { o = JSON.parse(testo); } catch (e) {} if (!o || typeof o !== 'object') return json({ errore: 'contenuto non valido' }, 400, h);
    try {
      if (url.pathname === '/foto') {
        const g = jpeg(o.dati, FOTO_MAX), m = jpeg(o.mini, MINI_MAX); if (!g || !m) return json({ errore: 'foto non valida o troppo grande' }, 415, h);
        const k = crypto.randomUUID(); await env.SITO.put('foto/' + k, g); await env.SITO.put('mini/' + k, m); return json({ k }, 201, h);
      }
      if (!o.sito || !Array.isArray(o.sito.notizie) || testo.length > SITO_MAX) return json({ errore: 'contenuto non valido' }, 400, h);
      const im = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(testo)))].map(x => x.toString(16).padStart(2, '0')).join('');
      if (im !== p.impronta) return json({ errore: 'qualcun altro sta pubblicando in questo momento, riprova' }, 409, h);
      await env.SITO.put('sito.json', JSON.stringify(o.sito));
      for (const k of (Array.isArray(o.elimina) ? o.elimina : []).filter(x => RE_ID.test(x)).slice(0, 20)) { await env.SITO.delete('foto/' + k); await env.SITO.delete('mini/' + k); }
      return json({ ok: true }, 200, h);
    } catch (e) { return json({ errore: 'archivio del sito non disponibile (spazio o limite giornaliero), riprova più tardi' }, 503, h); }
  }
};
