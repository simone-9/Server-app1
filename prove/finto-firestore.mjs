// Per le prove: la rete finta risponde a «tutta la raccolta»; qui si traducono su quella risposta le letture di un singolo
// documento e le interrogazioni (con lo stesso filtro di Firestore), e si annota cosa e' stato letto.
export function finto(rete, { lette = [], interroga = true } = {}) {
  return async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname !== 'firestore.googleapis.com' || (init.method && !['GET', 'POST'].includes(init.method))) return rete(url, init);
    const ok = (j, status = 200) => ({ ok: status < 300, status, json: async () => j, text: async () => JSON.stringify(j) });
    const [base, percorso] = url.split('/documents');
    const tutti = async (coll) => (await (await rete(`${base}/documents/${coll}?pageSize=300`, {})).json()).documents || [];
    if (init.method === 'POST' && u.pathname.endsWith(':runQuery')) {
      if (!interroga) return rete(url, init);   // la prova risponde da se' alle interrogazioni
      const q = JSON.parse(init.body).structuredQuery, { field, op, value } = q.where.fieldFilter;
      const coll = [percorso.replace(':runQuery', '').replace(/^\//, ''), q.from[0].collectionId].filter(Boolean).join('/');
      const leggi = (d) => field.fieldPath.split('.').reduce((v, k, i) => (i ? v?.mapValue?.fields?.[k] : v?.[k]), d.fields)?.stringValue;
      const passa = (v) => v !== undefined && (op === 'EQUAL' ? v === value.stringValue : v >= value.stringValue);
      lette.push('interroga ' + coll);
      return ok((await tutti(coll)).filter((d) => passa(leggi(d))).map((document) => ({ document })));
    }
    const parti = u.pathname.split('/documents/')[1].split('/');
    if (parti.length % 2 === 0 && !u.search) {   // percorso di un documento
      const id = decodeURIComponent(parti.pop()), coll = parti.join('/');
      lette.push(`documento ${coll}/${id}`);
      const d = (await tutti(coll)).find((x) => x.name.endsWith('/' + id));
      return d ? ok(d) : ok({ error: { code: 404 } }, 404);
    }
    lette.push('raccolta ' + parti.join('/'));
    return rete(url, init);
  };
}
