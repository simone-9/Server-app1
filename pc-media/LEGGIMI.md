# pc-media

Worker Cloudflare per foto e video degli interventi e per i libretti di circolazione dei mezzi (archivio R2, giurisdizione UE).
Il libretto si carica dalla scheda del veicolo (ambito `veicoli`): foto oppure PDF fino a 10 MB. Il PDF è ammesso solo in questo ambito.
Sito del gruppo (ambito `sito`): il modulo «Sito web» dell'app carica le foto e chiama `POST /sito`; il sito legge `GET /sito.json` e le foto
`GET /sito/<anno>/<file>` senza accesso. Solo questo ambito è pubblico. Le visite al sito non leggono Firestore.
Cartella radice del Worker: `pc-media`. Si aggiorna da solo a ogni modifica a questi file.

Ultimo aggiornamento: 2027-01-01.
