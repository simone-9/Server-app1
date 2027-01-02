"""Prove della rilettura dei PDF non riusciti. Si lancia con: python prove/monitor_rilettura_test.py (serve reportlab)"""
import io, os, sys, types
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "monitor-allerte"))
os.environ["PAUSA_PDF"] = "0"
import monitor_allerte as m
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Table


def ok(c, t):
    print(("OK   " if c else "FAIL ") + t)
    if not c: ok.fail = True
ok.fail = False


def avviso(livello):
    """Un avviso finto con lo stesso testo e la stessa tabella che il lettore si aspetta."""
    b, st = io.BytesIO(), getSampleStyleSheet()["Normal"]
    t = Table([["ZONA", "RISCHIO IDRAULICO", "RISCHIO VENTO"], ["E1", livello, "VERDE"]], style=[("GRID", (0, 0), (-1, -1), 1, colors.black)])
    SimpleDocTemplate(b).build([Paragraph(x, st) for x in (
        "AVVISO DI ALLERTA REGIONALE", "Documento n. 2/2027", "Emissione: sabato 2 gennaio 2027 ore 12:00",
        "ALLERTA PREVISTA PER OGGI - sabato 2 gennaio 2027")] + [t])
    return b.getvalue()


URL = "https://www.regione.veneto.it/documents/90748/14457793/AAR_270102.pdf/2faea354"
PAGINA = f'<html><a href="{URL}">Avviso di allerta regionale n. 2/2027</a></html>'
BUONO, WEB = avviso("GIALLA"), b"<!DOCTYPE html><html><body>Attendere</body></html>"


def giro(A, *file):
    """Un controllo in cui il PDF viene servito, in ordine, con i contenuti dati (l'ultimo si ripete)."""
    msgs, coda, scaricati = [], list(file), []
    def prendi(url, tentativi=6):
        if url == m.CFD_URL: return types.SimpleNamespace(text=PAGINA)
        c = coda.pop(0) if len(coda) > 1 else coda[0]
        scaricati.append(c)
        return types.SimpleNamespace(content=c, headers={"Content-Type": "x"})
    return m.passo_pdf(A, lambda t: msgs.append(t) or True, prendi), msgs, len(scaricati)


ok(m.problema_file(BUONO) is None and "pagina web" in m.problema_file(WEB) and "incompleto" in m.problema_file(BUONO[:len(BUONO) // 2]) and "vuoto" in m.problema_file(b""), "file buono, pagina web, troncato e vuoto riconosciuti")

A = m.ArchivioMemoria(); n, msgs, sc = giro(A, WEB, BUONO)
ok(n == 1 and not msgs and sc == 2 and A.liste["allerte_cfd_veneto"][0]["livello"] == "GIALLA", "primo scaricamento rotto, secondo buono: letto subito, nessun avviso")

A = m.ArchivioMemoria(); n, msgs, sc = giro(A, WEB)
ok(len(msgs) == 1 and "pagina web" in msgs[0] and sc == 3 and not A.liste, "sempre rotto: un avviso col motivo, nessun livello scritto")
n, msgs, _ = giro(A, BUONO[:400])
ok(n == 0 and not msgs and not A.liste, "controllo dopo, ancora rotto: nessun avviso ripetuto")
n, msgs, _ = giro(A, BUONO)
ok(n == 1 and len(msgs) == 1 and "ora ho letto" in msgs[0] and "GIALLA" in msgs[0] and A.doc["cfd_stato/monitor"]["daVerificare"] is None, "poi buono: letto, avviso chiuso con il livello")
ok(giro(A, BUONO)[1:] == ([], 0), "gia' letto: non si riscarica")

# caso reale del 2/1/2027: primo link chiuso (pagina di accesso), poi lo stesso avviso pubblicato con un altro link
A = m.ArchivioMemoria(); giro(A, WEB); PAGINA = PAGINA.replace("14457793", "14461444")
n, msgs, _ = giro(A, WEB); ok(not msgs, "link nuovo ancora rotto: nessun secondo avviso")
n, msgs, _ = giro(A, BUONO); ok(n == 1 and len(msgs) == 1 and "ora ho letto" in msgs[0], "stesso avviso con link nuovo: letto e avviso chiuso")
PAGINA = PAGINA.replace("14461444", "14457793")

A = m.ArchivioMemoria(); m_id = m.hashlib.sha1(URL.encode()).hexdigest()[:20]
A.scrivi(f"cfd_documenti/{m_id}", {"url": URL, "stato": "errore"})   # registrazione fatta prima di questa versione
ok(giro(A, BUONO)[0] == 1, "errore registrato dalla versione precedente: si rilegge")

A = m.ArchivioMemoria(); giro(A, WEB)
A.scrivi("cfd_stato/monitor", {"ultimaEmissione": "2027-01-02T14:00:00+01:00", "ultimoDocumento": "Bollettino 3"})
n, msgs, _ = giro(A, BUONO)
ok(n == 0 and not msgs and not A.liste and A.doc["cfd_stato/monitor"]["ultimoDocumento"] == "Bollettino 3" and A.doc["cfd_stato/monitor"]["daVerificare"] is None, "superato da un documento piu' recente: non riscrive i livelli")

# lo stesso documento da JSON ("002/2027") e da PDF ("2/2027") si registra una volta sola; un aggiornamento invece e' un documento nuovo
ok(m.numero_senza_zeri("002/2027") == "2/2027" and m.numero_senza_zeri("100/2027") == "100/2027", "numero del JSON senza zeri davanti")
A = m.ArchivioMemoria(); A.scrivi("cfd_stato/letti", {"chiavi": ["Avviso 2/2027#00"]})
ok(giro(A, BUONO)[0] == 0 and not A.liste, "gia' letto dal JSON: il PDF non crea un doppione")
PAGINA = PAGINA.replace("2/2027", "2/2027 agg. 01").replace("2faea354", "agg01")
ok(giro(A, BUONO)[0] == 1 and "Avviso 2/2027#01" in A.doc["cfd_stato/letti"]["chiavi"], "aggiornamento 01 pubblicato solo in PDF: letto")
PAGINA = PAGINA.replace("2/2027 agg. 01", "2/2027").replace("agg01", "2faea354")

A = m.ArchivioMemoria(); giro(A, WEB)
A.scrivi(f"cfd_documenti/{m_id}", {"tentativi": m.MAX_RILETTURE})
ok(giro(A, BUONO)[2] == 0, "dopo troppe riletture si smette")
sys.exit(1 if ok.fail else 0)
