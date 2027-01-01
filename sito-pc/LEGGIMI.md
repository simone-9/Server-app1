# sito-pc

Worker Cloudflare con l'archivio (Workers KV) di notizie e foto del sito pubblico del gruppo. È separato da Firebase e dall'archivio R2 delle foto degli interventi (`pc-media`).
Scrive solo il modulo «Sito web» dell'app, legge chiunque. Si aggiorna da solo a ogni modifica a questa cartella (workflow «Distribuisci Worker sito-pc», che crea anche l'archivio la prima volta).
Limiti gratuiti di KV: 1 GB, 100.000 letture e 1.000 scritture al giorno (ogni foto sono 2 scritture).
