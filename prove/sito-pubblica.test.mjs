// Sito del gruppo: file del ramo «sito» preparati dal contenuto pubblicato dall'app (Firestore finto)
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path'; import { tmpdir } from 'node:os';
import { prepara } from '../scripts/sito-pubblica.mjs';
const J = Buffer.from([0xff, 0xd8, 0xff, 1]), U = (i) => 'https://raw.githubusercontent.com/x/y/sito/foto/' + i + '.jpg', dir = () => mkdtempSync(join(tmpdir(), 'sito-'));
let pub = null, lette = []; const FOTO = { foto1: J, foto2: J, foto3: J };
const leggi = async (c, ids) => { lette.push(...ids); return c.endsWith('/config') ? (pub ? [{ id: 'pubblicato', campi: { json: JSON.stringify(pub) } }] : []) : ids.filter(i => FOTO[i]).map(i => ({ id: i, campi: { dati: i === 'foto3' ? 'data:text/html;base64,PGI+' : 'data:image/jpeg;base64,' + FOTO[i].toString('base64') } })); };
const A = dir(), B = dir(), C = dir(), V = dir();
assert.equal(await prepara(V, A, leggi), 'niente da pubblicare'); assert.deepEqual(readdirSync(A), []);
pub = { aggiornatoIl: '1', foto_gruppo: { file: U('foto3') }, foto: [{ file: U('foto2') }], notizie: [{ titolo: 'Perché', foto: [{ file: U('foto1') }, { file: U('sparita') }, { file: U('../../x') }] }] };
await prepara(V, A, leggi); let s = JSON.parse(readFileSync(join(A, 'sito.json'), 'utf8'));
assert.equal(s.notizie[0].titolo, 'Perché'); assert.equal(s.notizie[0].foto.length, 1); assert.equal(s.foto.length, 1); assert.equal(s.foto_gruppo, null, 'non è una foto'); assert.deepEqual(readdirSync(join(A, 'foto')).sort(), ['foto1.jpg', 'foto2.jpg']); assert.deepEqual(readFileSync(join(A, 'foto/foto1.jpg')), J);
lette = []; assert.equal(await prepara(A, B, leggi), 'sito già aggiornato'); assert.deepEqual(lette, ['pubblicato']); assert.ok(!existsSync(join(B, 'sito.json')));
pub = { aggiornatoIl: '2', foto_gruppo: null, foto: [], notizie: [{ titolo: 'B', foto: [{ file: U('foto1') }] }] }; lette = []; await prepara(A, C, leggi);
assert.deepEqual(lette, ['pubblicato'], 'la foto già pubblicata non si rilegge'); assert.deepEqual(readdirSync(join(C, 'foto')), ['foto1.jpg'], 'la foto tolta sparisce');
console.log('sito-pubblica: tutto ok');
