// Cancella da Firebase Authentication l'account di un utente eliminato dall'app (l'app non puo' farlo da sola se non conosce la sua password).
// Si avvia dall'app (Gestione utenti → Elimina) da Admin o Coordinatore: la richiesta si scrive in Firestore (raccolta «elimina_utente»)
// e il flusso riceve SOLO l'ID della richiesta e la conferma (il repository e' pubblico: nei parametri non compaiono indirizzi).
// Controlli: conferma «si»; richiesta in stato «richiesta» e recente; chi chiede e' Admin o Coordinatore; gli account con ruolo Admin non si cancellano mai;
// il ruolo dell'utente nell'app deve essere gia' stato tolto (altrimenti si rifiuta). Richiede FIREBASE_SERVICE_ACCOUNT. Nei registri solo esiti.
import { pathToFileURL } from 'node:url';
import { chiaveServizio, accessToken } from './push.mjs';

const MAX_ETA_MS = 15 * 60 * 1000;
const base = (k) => `https://firestore.googleapis.com/v1/projects/${k.project_id}/databases/(default)/documents`;
const sv = (d, c) => (d && d.fields && d.fields[c] && d.fields[c].stringValue) || '';

export async function eliminaUtente(id, opz = {}) {
  const env = opz.env || process.env, f = opz.fetch || fetch, log = opz.log || console.log;
  const rid = String(id || '').trim();
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(rid)) throw new Error('ID della richiesta non valido');
  if (String(opz.conferma ?? env.CONFERMA ?? '').trim().toLowerCase() !== 'si') throw new Error('Manca la conferma: scrivi «si» nel campo conferma');
  const k = chiaveServizio(env); if (!k) throw new Error('Manca il segreto FIREBASE_SERVICE_ACCOUNT');
  const tok = await accessToken(k, f), h = { authorization: 'Bearer ' + tok, 'content-type': 'application/json' };
  const url = `${base(k)}/elimina_utente/${rid}`;
  const esito = async (stato, msg) => { await f(`${url}?updateMask.fieldPaths=stato&updateMask.fieldPaths=esito&updateMask.fieldPaths=fatto`, { method: 'PATCH', headers: h, body: JSON.stringify({ fields: { stato: { stringValue: stato }, esito: { stringValue: msg }, fatto: { stringValue: new Date().toISOString() } } }) }); };
  const r = await f(url, { headers: h });
  if (!r.ok) throw new Error('Richiesta non trovata (' + r.status + ')');
  const d = await r.json();
  try {
    if (sv(d, 'stato') !== 'richiesta') throw new Error('La richiesta non è più in attesa');
    const eta = Date.now() - Date.parse(sv(d, 'creato')); if (!(eta >= -60000 && eta <= MAX_ETA_MS)) throw new Error('Richiesta scaduta: ripetila dall\'app');
    const email = sv(d, 'email').toLowerCase(), chi = sv(d, 'richiestoDa').toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('Indirizzo non valido');
    const rol = async (e) => { const x = await f(`${base(k)}/ruoli/${encodeURIComponent(e)}`, { headers: h }); return x.ok ? sv(await x.json(), 'role') : ''; };
    const ruoloChi = await rol(chi);
    if (ruoloChi !== 'Admin' && ruoloChi !== 'Coordinatore') throw new Error('Chi chiede la cancellazione non ha il permesso');
    if (email === chi) throw new Error('Non si può cancellare il proprio account');
    const ruoloUt = await rol(email);
    if (ruoloUt === 'Admin') throw new Error('Gli account Admin non si cancellano da qui');
    if (ruoloUt) throw new Error('L\'utente ha ancora un ruolo nell\'app: eliminalo prima dall\'app');
    const l = await f(`https://identitytoolkit.googleapis.com/v1/projects/${k.project_id}/accounts:lookup`, { method: 'POST', headers: h, body: JSON.stringify({ email: [email] }) });
    const lj = await l.json().catch(() => ({}));
    const uid = lj.users && lj.users[0] && lj.users[0].localId;
    if (!uid) { await esito('fatto', 'Account già assente'); log('Account già assente.'); return { ok: true, assente: true }; }
    const x = await f(`https://identitytoolkit.googleapis.com/v1/projects/${k.project_id}/accounts:delete`, { method: 'POST', headers: h, body: JSON.stringify({ localId: uid }) });
    if (!x.ok) throw new Error('Cancellazione non riuscita (' + x.status + ')');
    await f(`${base(k)}/pwd_da_cambiare/${encodeURIComponent(email)}`, { method: 'DELETE', headers: h }).catch(() => {});
    await esito('fatto', 'Account cancellato');
    log('Account cancellato.');
    return { ok: true };
  } catch (e) {
    try { await esito('errore', String(e.message || e).slice(0, 200)); } catch (e2) {}
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  eliminaUtente(process.env.RICHIESTA_ID).then(() => process.exit(0)).catch(e => { console.error('::error::' + (e.message || e)); process.exit(1); });
}
