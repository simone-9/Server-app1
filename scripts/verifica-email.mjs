// Stato di conferma dell'email degli utenti dell'app (Firebase Authentication) e invio del messaggio di conferma.
// Il browser non puo' leggere «emailVerified» degli altri utenti: lo legge questo script con l'account di servizio e lo scrive,
// come sola informazione si/no, nel documento di ogni utente («utenti_sistema»: emailStato = si | no | assente, emailControllata = data).
// Due modi:
//  - senza ID (avvio pianificato o a mano): aggiorna lo stato di tutti gli utenti;
//  - con ID (richiesta scritta dall'app da Admin o Coordinatore in «reset_password», con azione «verifica» o «rimanda»):
//    «verifica» aggiorna tutti, «rimanda» spedisce di nuovo il messaggio di conferma a un indirizzo.
// I parametri del flusso sono pubblici: contengono SOLO l'ID della richiesta. Nei registri compaiono solo conteggi, mai indirizzi.
// Richiede il segreto FIREBASE_SERVICE_ACCOUNT.
import { createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chiaveServizio, accessToken } from './push.mjs';
import { postaAttiva, inviaMail, spiegaErrore } from './posta.mjs';

const MAX_ETA_MS = 15 * 60 * 1000;
const API_KEY_APP = 'AIzaSyD7oco2vxAMjHY_WvxKnDSRPxkwOMf-Spk';   // chiave pubblica dell'app web (la stessa dell'app, non e' un segreto)
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const base = (k) => `https://firestore.googleapis.com/v1/projects/${k.project_id}/databases/(default)/documents`;
const sv = (d, c) => (d && d.fields && d.fields[c] && d.fields[c].stringValue) || '';
const emailDi = (u) => { const x = String(u || '').trim(); return (x.includes('@') ? x : x + '@curtarolo.it').toLowerCase(); };

// Elenco di tutti gli account di Authentication: email (minuscola) -> { uid, verificata }
export async function elencoAccount(k, h, f) {
  const m = new Map(); let pag = '';
  for (let i = 0; i < 50; i++) {
    const r = await f(`https://identitytoolkit.googleapis.com/v1/projects/${k.project_id}/accounts:batchGet?maxResults=500${pag ? '&nextPageToken=' + encodeURIComponent(pag) : ''}`, { headers: h });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Elenco account non riuscito (' + r.status + ')');
    for (const u of j.users || []) if (u.email) m.set(String(u.email).toLowerCase(), { uid: u.localId, verificata: !!u.emailVerified });
    pag = j.nextPageToken || ''; if (!pag) break;
  }
  return m;
}

// Scrive in ogni utente lo stato dell'email. Ritorna i conteggi.
export async function aggiornaStati(k, h, f, ora = new Date()) {
  const acc = await elencoAccount(k, h, f), cont = { si: 0, no: 0, assente: 0 };
  let pag = '';
  for (let i = 0; i < 50; i++) {
    const r = await f(`${base(k)}/utenti_sistema?pageSize=300&mask.fieldPaths=username${pag ? '&pageToken=' + encodeURIComponent(pag) : ''}`, { headers: h });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Elenco utenti non riuscito (' + r.status + ')');
    for (const d of j.documents || []) {
      const id = decodeURIComponent(d.name.split('/').pop());
      const a = acc.get(emailDi(sv(d, 'username') || id));
      const stato = !a ? 'assente' : a.verificata ? 'si' : 'no'; cont[stato]++;
      const p = await f(`${base(k)}/utenti_sistema/${encodeURIComponent(id)}?updateMask.fieldPaths=emailStato&updateMask.fieldPaths=emailControllata`, { method: 'PATCH', headers: h,
        body: JSON.stringify({ fields: { emailStato: { stringValue: stato }, emailControllata: { stringValue: ora.toISOString() } } }) });
      if (!p.ok) throw new Error('Scrittura dello stato non riuscita (' + p.status + ')');
    }
    pag = j.nextPageToken || ''; if (!pag) break;
  }
  return cont;
}

// Con la posta del gruppo configurata (SMTP_USER e SMTP_PASSWORD): Firebase crea soltanto il collegamento di conferma
// e il messaggio parte dalla casella Gmail del gruppo. Senza segreti si usa il messaggio di Firebase (vedi sotto).
export async function rimandaConGmail(k, h, f, email, env, trasporto) {
  const acc = (await elencoAccount(k, h, f)).get(email);
  if (!acc) throw new Error('Account non trovato in Authentication');
  if (acc.verificata) throw new Error('Questo indirizzo è già confermato');
  const s = await f(`https://identitytoolkit.googleapis.com/v1/projects/${k.project_id}/accounts:sendOobCode`, { method: 'POST', headers: h, body: JSON.stringify({ requestType: 'VERIFY_EMAIL', email, returnOobLink: true }) });
  const sj = await s.json().catch(() => ({}));
  if (!s.ok || !sj.oobLink) throw new Error('Collegamento di conferma non creato (' + s.status + (sj.error && sj.error.message ? ': ' + sj.error.message : '') + ')');
  try {
    await inviaMail(env, { a: email, oggetto: 'Conferma il tuo indirizzo email', link: sj.oobLink,
      testo: 'Ciao,\nper confermare il tuo indirizzo email e continuare a usare l\'app Gestione Emergenze apri il collegamento qui sotto.\nSe non hai chiesto tu questo messaggio puoi ignorarlo.\n\nProtezione Civile Curtarolo' }, trasporto);
  } catch (e) { throw new Error('Invio dalla casella del gruppo non riuscito: ' + spiegaErrore(e)); }
}

// Rimanda il messaggio di conferma: il server entra per un attimo come quell'utente (token personalizzato) e chiede a Firebase di spedire la verifica.
export async function rimandaConferma(k, h, f, email, apiKey = API_KEY_APP) {
  const acc = (await elencoAccount(k, h, f)).get(email);
  if (!acc) throw new Error('Account non trovato in Authentication');
  if (acc.verificata) throw new Error('Questo indirizzo è già confermato');
  const ora = Math.floor(Date.now() / 1000);
  const corpo = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({ iss: k.client_email, sub: k.client_email, aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit', iat: ora, exp: ora + 600, uid: acc.uid }));
  const token = corpo + '.' + b64u(createSign('RSA-SHA256').update(corpo).sign(k.private_key));
  const a = await f(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, returnSecureToken: true }) });
  const aj = await a.json().catch(() => ({}));
  if (!a.ok || !aj.idToken) throw new Error('Accesso tecnico non riuscito (' + a.status + ')');
  const s = await f(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${apiKey}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestType: 'VERIFY_EMAIL', idToken: aj.idToken }) });
  if (!s.ok) { const sj = await s.json().catch(() => ({})); throw new Error('Invio non riuscito (' + s.status + (sj.error && sj.error.message ? ': ' + sj.error.message : '') + ')'); }
}

export async function verificaEmail(id, opz = {}) {
  const env = opz.env || process.env, f = opz.fetch || fetch, log = opz.log || console.log;
  const k = chiaveServizio(env); if (!k) throw new Error('Manca il segreto FIREBASE_SERVICE_ACCOUNT');
  const tok = await accessToken(k, f), h = { authorization: 'Bearer ' + tok, 'content-type': 'application/json' };
  const rid = String(id || '').trim();
  if (!rid) { const c = await aggiornaStati(k, h, f); log(`Stato email aggiornato: ${c.si} confermate, ${c.no} da confermare, ${c.assente} senza account.`); return c; }
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(rid)) throw new Error('ID della richiesta non valido');
  const url = `${base(k)}/reset_password/${rid}`;
  const esito = async (stato, msg) => {
    await f(`${url}?updateMask.fieldPaths=stato&updateMask.fieldPaths=esito&updateMask.fieldPaths=fatto`, { method: 'PATCH', headers: h,
      body: JSON.stringify({ fields: { stato: { stringValue: stato }, esito: { stringValue: msg }, fatto: { stringValue: new Date().toISOString() } } }) });
  };
  const r = await f(url, { headers: h });
  if (!r.ok) throw new Error('Richiesta non trovata (' + r.status + ')');
  const d = await r.json();
  try {
    if (sv(d, 'stato') !== 'richiesta') throw new Error('La richiesta non è più in attesa');
    const eta = Date.now() - Date.parse(sv(d, 'creato')); if (!(eta >= -60000 && eta <= MAX_ETA_MS)) throw new Error('Richiesta scaduta: ripetila dall\'app');
    const azione = sv(d, 'azione'); if (azione !== 'verifica' && azione !== 'rimanda') throw new Error('Azione non riconosciuta');
    const chi = sv(d, 'richiestoDa').toLowerCase();
    const rol = async (e) => { const x = await f(`${base(k)}/ruoli/${encodeURIComponent(e)}`, { headers: h }); return x.ok ? sv(await x.json(), 'role') : ''; };
    const ruoloChi = await rol(chi);
    if (ruoloChi !== 'Admin' && ruoloChi !== 'Coordinatore') throw new Error('Chi chiede non ha il permesso');
    let msg;
    if (azione === 'rimanda') {
      const email = sv(d, 'email').toLowerCase();
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('Indirizzo non valido');
      if (opz.trasporto || postaAttiva(env)) await rimandaConGmail(k, h, f, email, env, opz.trasporto);
      else await rimandaConferma(k, h, f, email, env.FIREBASE_API_KEY || API_KEY_APP);
      await aggiornaStati(k, h, f); msg = 'Messaggio di conferma inviato';
    } else { const c = await aggiornaStati(k, h, f); msg = `Aggiornato: ${c.si} confermate, ${c.no} da confermare`; }
    await esito('fatto', msg); log(msg);
    return { ok: true };
  } catch (e) { try { await esito('errore', String(e.message || e).slice(0, 200)); } catch (e2) {} throw e; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verificaEmail(process.env.RICHIESTA_ID).then(() => process.exit(0)).catch(e => { console.error('::error::' + (e.message || e)); process.exit(1); });
}
