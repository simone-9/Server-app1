// Reimposta la password di un utente dell'app (accesso con nome utente o email) con una password temporanea.
// Si avvia dall'app: l'Admin o il Coordinatore scrive la richiesta in Firestore (raccolta «reset_password», col documento che contiene
// la password temporanea) e avvia il flusso passando SOLO l'ID della richiesta e la conferma: il repository e' pubblico, quindi nei
// parametri non deve mai comparire una password. Lo script:
//  1. rifiuta di lavorare senza la conferma «si» o se la richiesta non e' in stato «richiesta» / e' troppo vecchia;
//  2. controlla che chi la chiede sia Admin o Coordinatore (dal suo profilo in «ruoli») e che il Coordinatore non tocchi un Admin;
//  3. cambia la password in Firebase Authentication e segna l'utente «da cambiare» (raccolta «pwd_da_cambiare»): al primo accesso
//     l'app gli fa scegliere la sua;
//  4. toglie la password dalla richiesta e scrive l'esito (stato «fatto» o «errore»).
// Richiede il segreto FIREBASE_SERVICE_ACCOUNT. Nei registri compaiono solo esiti, mai indirizzi o password.
import { pathToFileURL } from 'node:url';
import { chiaveServizio, accessToken } from './push.mjs';

const MAX_ETA_MS = 15 * 60 * 1000;   // una richiesta piu' vecchia di 15 minuti non si esegue
const base = (k) => `https://firestore.googleapis.com/v1/projects/${k.project_id}/databases/(default)/documents`;
const sv = (d, c) => (d && d.fields && d.fields[c] && d.fields[c].stringValue) || '';

export async function resetPassword(id, opz = {}) {
  const env = opz.env || process.env, f = opz.fetch || fetch, log = opz.log || console.log;
  const rid = String(id || '').trim();
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(rid)) throw new Error('ID della richiesta non valido');
  if (String(opz.conferma ?? env.CONFERMA ?? '').trim().toLowerCase() !== 'si') throw new Error('Manca la conferma: scrivi «si» nel campo conferma');
  const k = chiaveServizio(env); if (!k) throw new Error('Manca il segreto FIREBASE_SERVICE_ACCOUNT');
  const tok = await accessToken(k, f), h = { authorization: 'Bearer ' + tok, 'content-type': 'application/json' };
  const url = `${base(k)}/reset_password/${rid}`;
  const esito = async (stato, msg) => {   // toglie la password dalla richiesta e scrive l'esito
    await f(`${url}?updateMask.fieldPaths=stato&updateMask.fieldPaths=esito&updateMask.fieldPaths=password&updateMask.fieldPaths=fatto`, { method: 'PATCH', headers: h,
      body: JSON.stringify({ fields: { stato: { stringValue: stato }, esito: { stringValue: msg }, fatto: { stringValue: new Date().toISOString() } } }) });
  };
  const r = await f(url, { headers: h });
  if (!r.ok) throw new Error('Richiesta non trovata (' + r.status + ')');
  const d = await r.json();
  try {
    if (sv(d, 'stato') !== 'richiesta') throw new Error('La richiesta non è più in attesa');
    const eta = Date.now() - Date.parse(sv(d, 'creato')); if (!(eta >= -60000 && eta <= MAX_ETA_MS)) throw new Error('Richiesta scaduta: ripetila dall\'app');
    const email = sv(d, 'email').toLowerCase(), pwd = sv(d, 'password'), chi = sv(d, 'richiestoDa').toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('Indirizzo non valido');
    if (pwd.length < 8 || pwd.length > 64) throw new Error('La password temporanea deve avere da 8 a 64 caratteri');
    // chi chiede deve essere Admin o Coordinatore
    const rol = async (e) => { const x = await f(`${base(k)}/ruoli/${encodeURIComponent(e)}`, { headers: h }); return x.ok ? sv(await x.json(), 'role') : ''; };
    const ruoloChi = await rol(chi);
    if (ruoloChi !== 'Admin' && ruoloChi !== 'Coordinatore') throw new Error('Chi chiede il reset non ha il permesso');
    if (ruoloChi === 'Coordinatore' && (await rol(email)) === 'Admin') throw new Error('Il Coordinatore non può reimpostare la password dell\'Admin');
    // trova l'account e cambia la password
    const l = await f(`https://identitytoolkit.googleapis.com/v1/projects/${k.project_id}/accounts:lookup`, { method: 'POST', headers: h, body: JSON.stringify({ email: [email] }) });
    const lj = await l.json().catch(() => ({}));
    const uid = lj.users && lj.users[0] && lj.users[0].localId;
    if (!l.ok || !uid) throw new Error('Account non trovato in Authentication');
    const u = await f(`https://identitytoolkit.googleapis.com/v1/projects/${k.project_id}/accounts:update`, { method: 'POST', headers: h, body: JSON.stringify({ localId: uid, password: pwd }) });
    if (!u.ok) throw new Error('Cambio password non riuscito (' + u.status + ')');
    // da cambiare al primo accesso
    const p = await f(`${base(k)}/pwd_da_cambiare/${encodeURIComponent(email)}`, { method: 'PATCH', headers: h, body: JSON.stringify({ fields: { creato: { stringValue: new Date().toISOString() }, motivo: { stringValue: 'reset' } } }) });
    if (!p.ok) throw new Error('Password cambiata, ma non segnata «da cambiare» (' + p.status + ')');
    await esito('fatto', 'Password reimpostata');
    log('Reset eseguito.');
    return { ok: true };
  } catch (e) {
    try { await esito('errore', String(e.message || e).slice(0, 200)); } catch (e2) {}
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  resetPassword(process.env.RESET_ID).then(() => process.exit(0)).catch(e => { console.error('::error::' + (e.message || e)); process.exit(1); });
}
