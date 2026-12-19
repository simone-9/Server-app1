// Invio email dalla casella Gmail del gruppo (SMTP con password per app). Nessuna credenziale nel codice:
// SMTP_USER e SMTP_PASSWORD arrivano dai segreti del repository. Senza segreti l'invio e' semplicemente disattivato.
// Facoltativi (variabili del repository): SMTP_HOST (predefinito smtp.gmail.com), SMTP_PORT (predefinita 465), NOME_MITTENTE.
export const postaAttiva = (env = process.env) => !!(env.SMTP_USER && env.SMTP_PASSWORD);

// Indirizzi finti usati dall'app (nomi utente semplici @curtarolo.it, utenti creati con badge bdg-...@badge.curtarolo.it, @pc-gruppi.it):
// qualunque dominio interno (anche sottodomini) o indirizzo bdg-* non riceve posta.
export const indirizzoReale = (e) => {
  const x = String(e || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) && !/@([a-z0-9-]+\.)*(curtarolo\.it|pc-gruppi\.it)$/.test(x) && !/^bdg-/.test(x);
};

export async function creaTrasporto(env = process.env) {
  if (!postaAttiva(env)) throw new Error('Segreti SMTP_USER e SMTP_PASSWORD mancanti');
  const nm = await import('nodemailer');
  const porta = Number(env.SMTP_PORT) || 465;
  return (nm.default || nm).createTransport({ host: env.SMTP_HOST || 'smtp.gmail.com', port: porta, secure: porta === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }, connectionTimeout: 20000, socketTimeout: 30000 });
}

const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function corpoHtml(testo, link) {
  let h = esc(testo).replace(/\r?\n/g, '<br>');
  if (link) h += '<br><br><a href="' + esc(link) + '" style="display:inline-block;padding:10px 18px;background:#1a4f8b;color:#fff;text-decoration:none;border-radius:6px">Apri il collegamento</a>';
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">' + h + '</div>';
}

// Spedisce una mail. Ritorna false se la posta non e' configurata. Gli errori vengono lanciati (spiegaErrore per il testo).
// ccn (facoltativo): destinatari in copia nascosta; in quel caso «a» puo' mancare e la mail e' indirizzata alla casella del gruppo stessa.
export async function inviaMail(env, { a, ccn, oggetto, testo, link, allegati }, trasporto) {
  if (!postaAttiva(env) && !trasporto) return false;
  const dest = [].concat(a || []).filter(indirizzoReale), nascosti = [].concat(ccn || []).filter(indirizzoReale);
  if (!dest.length && !nascosti.length) throw new Error('Nessun indirizzo valido');
  const t = trasporto || await creaTrasporto(env);
  const nome = String(env.NOME_MITTENTE || 'Protezione Civile Curtarolo').replace(/["<>\r\n]/g, '');
  await t.sendMail({ from: `"${nome}" <${env.SMTP_USER}>`, to: (dest.length ? dest : [env.SMTP_USER]).join(', '), bcc: nascosti.length ? nascosti.join(', ') : undefined, replyTo: env.SMTP_USER, subject: String(oggetto).replace(/[\r\n]+/g, ' ').trim(),
    text: String(testo) + (link ? '\n\n' + link : ''), html: corpoHtml(testo, link), attachments: allegati });
  return true;
}

export function spiegaErrore(e) {
  const c = String((e && e.code) || ''), rc = Number(e && e.responseCode) || 0;
  if (c === 'EAUTH' || rc === 535) return 'Gmail ha rifiutato l\'accesso: controlla SMTP_USER e SMTP_PASSWORD (serve la password per app di 16 lettere, con verifica in due passaggi attiva)';
  if (c === 'ETIMEDOUT' || c === 'ECONNECTION' || c === 'ESOCKET') return 'Il server di posta non risponde';
  return String((e && e.message) || e).slice(0, 160);
}
