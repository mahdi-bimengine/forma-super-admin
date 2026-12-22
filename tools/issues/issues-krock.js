// issues-krock.js — vilka element som krockar i ett ärende, och exakt var.
//
// Tre steg, från säkrast till osäkrast:
//   1. Clashgruppen. Ett ärende som skapats ur en krock i Model Coordination är
//      kopplat till en clashgrupp. Clashkörningens resultatfiler säger vilka två
//      objekt som krockar (vänster och höger), och egenskapskatalogen (Model
//      Properties) översätter dem till elementens GlobalId eller UniqueId.
//   2. Geometrin. Saknas clashgruppen (eller finns inte elementen i den lätta
//      modellen) letas det som skär elementet vid nålen upp i den lätta modellen.
//      Resultatet visas som "trolig krock".
//   3. Inget hittas: bara nålen visas, som förut.
//
// Krockens plats räknas ut ur elementens egna ytor (iskrSkarning): trianglarna i
// det ena skärs mot trianglarna i det andra, och linjerna där de möts är
// krocken. Det beror inte på Autodesks koordinater, så platsen är lika exakt för
// ärenden med nålen på en Revit-modell som på en IFC.
//
// Resultatfilerna (docs: "Working with Clash Results") är packade JSON:
//   scope-version-document         [{ id, urn }]                          filversionerna
//   scope-version-clash-instance   [{ cid, ldid, lvid, rdid, rvid, … }]   krock → fil och objekt
//   scope-version-clash            [{ id, clash, dist, status }]
// De kan vara mycket stora. De läses därför som en ström, och bara posterna för
// krockar som hör till ärenden sparas.

const _iskr = {
  grupper: new Map(),   // projekt-id → löfte: Map(ärende-id → [{ testId, clashar, setNamn }])
  test:    new Map(),   // "projekt|test" → löfte: Map(clash-id → { v: {urn, id}, h: {urn, id}, dist })
  element: new Map(),   // "projekt|version-urn|id" → { guid, ext, namn } eller null
  katalog: new Map(),   // "projekt|version-urn" → löfte om { indexId, karta }
  par:     new Map(),   // ärende-id → löfte: { par: [...], fel } (iskrPar)
  vila:    new Map(),   // projekt-id → { till, fel }: Autodesk nekade nyss, fråga inte igen förrän då
};

const ISKR_MAX_PAR      = 60;     // så många krockar per ärende slås upp
const ISKR_MAX_TRI_PAR  = 3e6;    // tak för triangeljämförelser per krock
const ISKR_MAX_KANDIDAT = 40;     // element som provas när krocken räknas ut ur geometrin
const ISKR_VILA_MS     = 3 * 60e3; // så länge vilar frågorna när Autodesk har nekat (403, 429)
const ISKR_NAL_M        = 0.3;    // element så här nära nålen räknas som "vid nålen"

// ── 1. Clashgruppen ───────────────────────────────────────────────────────────

// Projektets ärendekopplade clashgrupper, per ärende. Ett model set som inte går
// att läsa hoppas över, så att de andra ändå kan användas.
function iskrGrupper(pid) {
  if (!_iskr.grupper.has(pid)) {
    const lofte = (async () => {
      const ut = new Map();
      let fel = null;
      const set = await isMcLas('Läsa model set', () => listModelSets(pid));
      await Promise.all(set.map(async ms => {
        try {
          for (const g of await isMcLas(`Läsa clashgrupper i "${ms.name}"`, () => listAssignedClashGroups(pid, ms.id))) {
            if (!g.issueId) continue;
            if (!ut.has(g.issueId)) ut.set(g.issueId, []);
            ut.get(g.issueId).push({ testId: g.clashTestId, clashar: g.clashes || g.clashIds || [], setId: ms.id, setNamn: ms.name });
          }
        } catch (err) { fel = err; console.warn('Krock: clashgrupper', err); }
      }));
      if (!ut.size && fel) throw fel;
      return ut;
    })();
    lofte.catch(() => _iskr.grupper.delete(pid));
    _iskr.grupper.set(pid, lofte);
  }
  return _iskr.grupper.get(pid);
}

// Läser en packad resultatfil som en ström och ropar varje(text) för varje
// innersta { … }. Filen packas aldrig upp i sin helhet i minnet.
async function iskrStrom(resurs, varje) {
  const svar = await fetch(resurs.url, { headers: resurs.headers || {} });
  if (!svar.ok) throw new Error(`Clashresultatet svarade ${svar.status}`);
  // Vissa servrar packar upp filen redan på vägen. De två första byten avgör.
  const lasare = svar.body.getReader();
  const forsta = await lasare.read();
  const bitar = new ReadableStream({
    start(c) { if (forsta.value) c.enqueue(forsta.value); if (forsta.done) c.close(); },
    async pull(c) { const { done, value } = await lasare.read(); if (done) c.close(); else c.enqueue(value); },
    cancel(r) { return lasare.cancel(r); },
  });
  const packad = forsta.value?.[0] === 0x1f && forsta.value?.[1] === 0x8b;
  const text = (packad ? bitar.pipeThrough(new DecompressionStream('gzip')) : bitar).pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { done, value } = await text.read();
    if (done) break;
    rest += value;
    let slut = 0;
    const re = /\{[^{}]*\}/g;
    for (let m; (m = re.exec(rest));) { varje(m[0]); slut = re.lastIndex; }
    const oppen = rest.lastIndexOf('{');
    rest = oppen >= slut ? rest.slice(oppen) : '';
  }
}

function iskrUrn(urn) {
  const s = String(urn || '');
  if (s.startsWith('urn:')) return s;
  try { return atob(s.replace(/-/g, '+').replace(/_/g, '/')); } catch { return s; }
}

// Krockarna i en clashkörning som hör till något ärende.
function iskrTest(pid, testId) {
  const nyckel = `${pid}|${testId}`;
  if (!_iskr.test.has(nyckel)) {
    const lofte = (async () => {
      const sokta = new Set();
      for (const lista of (await iskrGrupper(pid)).values()) for (const g of lista) if (g.testId === testId) g.clashar.forEach(c => sokta.add(String(c)));
      const resurser = await isMcLas('Läsa clashresultat', () => listClashTestResources(pid, testId));
      const fil = slag => resurser.find(r => String(r.type || '').startsWith(`${slag}.`) && /json/i.test(r.extension || r.type || 'json'));
      const instanser = fil('scope-version-clash-instance'), dokument = fil('scope-version-document'), krockar = fil('scope-version-clash');
      if (!instanser || !dokument) throw new Error('Clashkörningens resultatfiler saknas.');

      const urn = new Map();
      await iskrStrom(dokument, t => { const d = JSON.parse(t); if (d.id !== undefined && d.urn) urn.set(String(d.id), iskrUrn(d.urn)); });
      const ut = new Map();
      await iskrStrom(instanser, t => {
        const id = /"cid"\s*:\s*"?([^",}\s]+)/.exec(t)?.[1];
        if (id === undefined || !sokta.has(id) || ut.has(id)) return;
        const i = JSON.parse(t);
        ut.set(id, { v: { urn: urn.get(String(i.ldid)), id: i.lvid }, h: { urn: urn.get(String(i.rdid)), id: i.rvid }, dist: null });
      });
      // Avståndet är bara till för visning; går filen inte att läsa klarar vi oss utan.
      if (krockar) await iskrStrom(krockar, t => {
        const id = /"id"\s*:\s*"?([^",}\s]+)/.exec(t)?.[1];
        if (!ut.has(id)) return;
        const d = JSON.parse(t).dist;
        if (Number.isFinite(d)) ut.get(id).dist = d;
      }).catch(err => console.warn('Krock: avstånd', err));
      return ut;
    })();
    lofte.catch(() => _iskr.test.delete(nyckel));
    _iskr.test.set(nyckel, lofte);
  }
  return _iskr.test.get(nyckel);
}

function iskrKatalog(pid, versionUrn) {
  const nyckel = `${pid}|${versionUrn}`;
  if (!_iskr.katalog.has(nyckel)) {
    const lofte = (async () => {
      const index = (await pkIndexera(pid, [versionUrn]))[versionUrn];
      if (index.state !== 'FINISHED') throw new Error(`Egenskapskatalogen kunde inte byggas (${index.state}).`);
      return { indexId: index.indexId, karta: await pkLasKatalog(index) };
    })();
    lofte.catch(() => _iskr.katalog.delete(nyckel));
    _iskr.katalog.set(nyckel, lofte);
  }
  return _iskr.katalog.get(nyckel);
}

// Slår upp objekten i en filversion. Clashtjänstens objektnummer är visarens
// (SVF2). Katalogen har också de äldre numren (lmvId), och ärendets nål avgör
// vilka som gäller: elementet nålen sitter på ska finnas bland träffarna.
async function iskrSlaUpp(pid, versionUrn, ids, nal) {
  const nyckel = id => `${pid}|${versionUrn}|${id}`;
  const saknas = [...new Set(ids)].filter(id => !_iskr.element.has(nyckel(id)));
  if (!saknas.length) return;
  const { indexId, karta } = await iskrKatalog(pid, versionUrn);
  const kol = { svf2: 's.svf2Id', lmv: 's.lmvId', ext: 's.externalId' };
  if (karta.s.namn) kol.namn = `s.props.${karta.s.namn}`;
  const guidFalt = karta.s.ifcGuid ? [karta.s.ifcGuid] : (karta.perNamn.get('IfcGUID') || []).slice(0, 3);
  guidFalt.forEach((k, i) => { kol[`g${i}a`] = `s.props.${k}`; kol[`g${i}b`] = `s.propsIgnored.${k}`; });
  const rader = await pkFraga(pid, indexId, { $or: [{ $in: ['s.svf2Id', ...saknas] }, { $in: ['s.lmvId', ...saknas] }] }, kol);
  const per = falt => new Map(rader.filter(r => r[falt] != null).map(r => [String(r[falt]), r]));
  const svf2 = per('svf2'), lmv = per('lmv');
  const harNal = m => !!nal && saknas.some(id => { const r = m.get(String(id)); return r && (r.ext === nal || iskrRadGuid(r) === nal); });
  const ratt = !harNal(svf2) && harNal(lmv) ? lmv : svf2;
  for (const id of saknas) {
    const r = ratt.get(String(id));
    _iskr.element.set(nyckel(id), r ? { ext: r.ext == null ? '' : String(r.ext), guid: iskrRadGuid(r), namn: r.namn == null ? '' : String(r.namn) } : null);
  }
}

function iskrRadGuid(r) {
  for (const [k, v] of Object.entries(r)) if (/^g\d/.test(k)) for (const x of [].concat(v)) if (isfArIfcGuid(x)) return x;
  return null;
}

// Ärendets krockar enligt Model Coordination: [{ v, h, dist }], där v och h är
// { lineage, guid, ext, namn }. Tomt om ärendet inte hör till någon clashgrupp.
function iskrPar(pid, arendeId, nal) {
  if (!_iskr.par.has(arendeId)) {
    const vila = _iskr.vila.get(pid);
    if (vila?.till > Date.now()) return Promise.reject(new Error(vila.fel));
    const lofte = (async () => {
      const grupper = (await iskrGrupper(pid)).get(arendeId) || [];
      const ut = [];
      let totalt = 0;
      for (const g of grupper) {
        totalt += g.clashar.length;
        const test = await iskrTest(pid, g.testId);
        const poster = g.clashar.map(id => test.get(String(id))).filter(p => p?.v.urn && p?.h.urn).slice(0, ISKR_MAX_PAR - ut.length);
        const perFil = new Map();
        for (const p of poster) for (const s of [p.v, p.h]) { if (!perFil.has(s.urn)) perFil.set(s.urn, []); perFil.get(s.urn).push(s.id); }
        await Promise.all([...perFil].map(([urn, ids]) => iskrSlaUpp(pid, urn, ids, nal)));
        const sida = s => ({ lineage: iskrLineage(s.urn), ...(_iskr.element.get(`${pid}|${s.urn}|${s.id}`) || { ext: '', guid: null, namn: '' }) });
        for (const p of poster) ut.push({ v: sida(p.v), h: sida(p.h), dist: p.dist });
      }
      return { par: ut, totalt };
    })();
    lofte.catch(err => {
      _iskr.par.delete(arendeId);
      const fel = String(err.message || err);
      if (/\b(403|429)\b/.test(fel)) _iskr.vila.set(pid, { till: Date.now() + ISKR_VILA_MS, fel });
    });
    _iskr.par.set(arendeId, lofte);
  }
  return _iskr.par.get(arendeId);
}

// Versionens urn (…fs.file:vf.<id>?version=3) → filens (…dm.lineage:<id>).
function iskrLineage(urn) {
  return isvLineage(urn).replace(/:fs\.file:vf\./, ':dm.lineage:');
}

// ── Elementet i den lätta modellen ────────────────────────────────────────────
// I tur och ordning: GlobalId ur katalogen, externalId som GlobalId (IFC), och
// Revits regel UniqueId → GlobalId. Sist Revits ElementId, som IFC-exporten
// skriver i Tag. Det numret är bara unikt inom en Revit-fil, så det godtas bara
// om exakt ett element i hela den lätta modellen har det.
function iskrGuider(sida) {
  return [...new Set([sida.guid, isfArIfcGuid(sida.ext) ? sida.ext : null, isfRevitTillIfcGuid(sida.ext)].filter(Boolean))];
}

async function iskrHitta(sida) {
  const v = _isf.varld;
  const guider = iskrGuider(sida);
  const modeller = [...v.fm.list.values()].sort((a, b) => (b.modelId === sida.lineage) - (a.modelId === sida.lineage));
  if (guider.length) {
    for (const m of modeller) {
      const ids = await m.getLocalIdsByGuids(guider).catch(() => []);
      const id = ids.find(x => x != null);
      if (id != null) { iskrMinnsFil(sida.lineage, m.modelId); return { modelId: m.modelId, localId: id }; }
    }
  }
  const revitId = /-([0-9a-f]{8})$/i.exec(sida.ext || '')?.[1];
  if (!revitId || !/^[0-9a-f]{8}-/i.test(sida.ext)) return null;
  const tag = new RegExp(`^${parseInt(revitId, 16)}$`);
  const traffar = [];
  for (const m of modeller) {
    const ids = await m.getItemsByQuery({ attributes: { queries: [{ name: /^Tag$/, value: tag }] } }).catch(() => []);
    for (const id of ids) traffar.push({ modelId: m.modelId, localId: id, viaTag: true });
    if (traffar.length > 1) return null;
  }
  return traffar[0] || null;
}

// Vilken IFC-fil en Revit-fils element ligger i går bara att veta när ett element
// har hittats. Det sparas i webbläsaren, så att rätt IFC laddas först nästa gång.
function iskrMinnsFil(lineage, modelId) {
  if (!lineage || lineage === modelId) return;
  const nyckel = `isf-revit-ifc:${_isf.projektId}`, karta = isvLasVal(nyckel, {});
  if ((karta[lineage] || []).includes(modelId)) return;
  karta[lineage] = [...(karta[lineage] || []), modelId];
  isvSparaVal(nyckel, karta);
}

// ── 2. Krocken ur geometrin ───────────────────────────────────────────────────

// Elementets trianglar i visarens koordinater, bara de som når in i lådan.
// { tri: Float64Array (9 tal per triangel), lada: hela elementets låda }
async function iskrTrianglar(el, lada = null) {
  const v = _isf.varld;
  const T = v.THREE;
  const m = v.fm.list.get(el.modelId);
  const [delar] = await m.getItemsGeometry([el.localId]);
  m.object.updateMatrixWorld(true);
  const ut = [], hel = new T.Box3();
  const p = [new T.Vector3(), new T.Vector3(), new T.Vector3()], b = new T.Box3();
  for (const d of delar || []) {
    if (!d?.positions || !d.indices) continue;
    const matris = m.object.matrixWorld.clone().multiply(d.transform);
    for (let i = 0; i + 2 < d.indices.length; i += 3) {
      b.makeEmpty();
      for (let k = 0; k < 3; k++) b.expandByPoint(p[k].fromArray(d.positions, d.indices[i + k] * 3).applyMatrix4(matris));
      hel.union(b);
      if (lada && !b.intersectsBox(lada)) continue;
      ut.push(p[0].x, p[0].y, p[0].z, p[1].x, p[1].y, p[1].z, p[2].x, p[2].y, p[2].z);
    }
  }
  return { tri: Float64Array.from(ut), lada: hel };
}

// Linjerna där två elements ytor möts. Svar:
//   { typ: 'skar',  linjer, lada, mitt }   ytorna skär varandra
//   { typ: 'inuti', lada, mitt }           det ena ligger helt inne i det andra
//   { typ: 'nara',  lada, mitt, avstand }  de rör inte varandra (krock med tolerans)
async function iskrSkarning(a, b) {
  const v = _isf.varld;
  const T = v.THREE;
  const [la, lb] = await Promise.all([a, b].map(e => v.fm.list.get(e.modelId).getMergedBox([e.localId])));
  const gemensam = la.clone().intersect(lb);
  if (!gemensam.isEmpty()) {
    const sok = gemensam.clone().expandByScalar(0.001);
    const [ta, tb] = await Promise.all([iskrTrianglar(a, sok), iskrTrianglar(b, sok)]);
    const linjer = iskrTriSkarning(ta.tri, tb.tri);
    if (linjer.length) {
      const lada = new T.Box3().setFromArray(linjer);
      // djup: ungefär hur långt elementen går in i varandra (0 när de bara nuddar).
      return { typ: 'skar', linjer, lada, mitt: lada.getCenter(new T.Vector3()), djup: Math.min(...gemensam.getSize(new T.Vector3()).toArray()) };
    }
    const inne = await iskrInuti(a, b) || await iskrInuti(b, a);
    if (inne) return { typ: 'inuti', lada: gemensam, mitt: gemensam.getCenter(new T.Vector3()) };
  }
  const n = await iskrNarmast(a, b, la, lb);
  const lada = new T.Box3().setFromPoints([n.pa, n.pb]);
  return { typ: 'nara', lada, mitt: lada.getCenter(new T.Vector3()), avstand: n.avstand, hogst: Math.sqrt(n.d2) };
}

// ── Trianglar i ett träd ──────────────────────────────────────────────────────
// Trianglarnas lådor delas på mitten om och om igen. Då behöver varje triangel
// bara jämföras med dem som ligger nära, även när elementen har tusentals.

function iskrTrad(tri) {
  const n = tri.length / 9;
  const lador = new Float64Array(n * 6), ordning = Int32Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const x = tri[i * 9 + k], y = tri[i * 9 + 3 + k], z = tri[i * 9 + 6 + k];
    lador[i * 6 + k] = Math.min(x, y, z);
    lador[i * 6 + 3 + k] = Math.max(x, y, z);
  }
  const bygg = (fran, till) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = fran; i < till; i++) for (let k = 0; k < 3; k++) {
      const l = ordning[i] * 6 + k;
      if (lador[l] < b[k]) b[k] = lador[l];
      if (lador[l + 3] > b[k + 3]) b[k + 3] = lador[l + 3];
    }
    const nod = { b, fran, till, v: null, h: null };
    if (till - fran > 4) {
      const s = [b[3] - b[0], b[4] - b[1], b[5] - b[2]], k = s.indexOf(Math.max(...s));
      ordning.subarray(fran, till).sort((x, y) => lador[x * 6 + k] + lador[x * 6 + 3 + k] - lador[y * 6 + k] - lador[y * 6 + 3 + k]);
      const mitt = (fran + till) >> 1;
      nod.v = bygg(fran, mitt);
      nod.h = bygg(mitt, till);
    }
    return nod;
  };
  return { rot: n ? bygg(0, n) : null, lador, ordning };
}

// Kvadraten på avståndet mellan två lådor [minx, miny, minz, maxx, maxy, maxz],
// som börjar på plats i och j i sina listor.
function iskrLadAvstand2(A, i, B, j) {
  let d2 = 0;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(0, A[i + k] - B[j + 3 + k], B[j + k] - A[i + 3 + k]);
    d2 += d * d;
  }
  return d2;
}

// Kortaste avståndet mellan två elements ytor, och punkterna där. Räkningen
// släpper fram sidan med jämna mellanrum. Tar den för lång tid blir avstand
// null, och d2 säger då hur långt det är som mest.
const ISKR_MAX_NARA_MS = 2000;
const ISKR_PAUS_MS     = 12;

async function iskrNarmast(a, b, la, lb) {
  const T = _isf.varld.THREE;
  const V = () => new T.Vector3();
  const [{ tri: A }, { tri: B }] = await Promise.all([iskrTrianglar(a), iskrTrianglar(b)]);
  const ut = { pa: V(), pb: V(), d2: Infinity };
  // Ett första mått mellan utspridda hörn räcker för att sålla bort nästan allt.
  const p = V(), q = V();
  const glest = t => { const steg = Math.max(1, Math.ceil(t.length / 3 / 300)), l = []; for (let i = 0; i < t.length; i += 3 * steg) l.push(new T.Vector3(t[i], t[i + 1], t[i + 2])); return l; };
  const gb = glest(B);
  for (const x of glest(A)) for (const y of gb) { const d = x.distanceToSquared(y); if (d < ut.d2) { ut.d2 = d; ut.pa.copy(x); ut.pb.copy(y); } }
  if (!Number.isFinite(ut.d2)) {   // geometri saknas: lådorna får räcka
    la.clampPoint(lb.getCenter(p), ut.pa);
    lb.clampPoint(ut.pa, ut.pb);
    return { ...ut, avstand: null };
  }
  const trianglar = new Map();
  const triangel = (t, i) => new T.Triangle(...[0, 3, 6].map(k => new T.Vector3(t[i * 9 + k], t[i * 9 + k + 1], t[i * 9 + k + 2])));
  const prova = (x, y) => { const d = x.distanceToSquared(y); if (d < ut.d2) { ut.d2 = d; ut.pa.copy(x); ut.pb.copy(y); } };
  const paus = () => new Promise(r => setTimeout(r, 0));
  await paus();
  const tradA = iskrTrad(A);
  await paus();
  const tradB = iskrTrad(B), ladB = [...lb.min.toArray(), ...lb.max.toArray()];
  // De av a:s trianglar som ligger närmast b först: då sållas resten bort fort.
  const ko = [...tradA.ordning].map(i => ({ i, d2: iskrLadAvstand2(tradA.lador, i * 6, ladB, 0) })).filter(x => x.d2 < ut.d2).sort((x, y) => x.d2 - y.d2);
  const start = performance.now();
  let senast = start;
  for (const { i, d2 } of ko) {
    if (d2 >= ut.d2) break;
    const nu = performance.now();
    if (nu - start > ISKR_MAX_NARA_MS) return { ...ut, avstand: null };
    if (nu - senast > ISKR_PAUS_MS) { await paus(); senast = performance.now(); }
    const x = triangel(A, i), ha = [x.a, x.b, x.c];
    const stack = [tradB.rot];
    while (stack.length) {
      const nod = stack.pop();
      if (iskrLadAvstand2(tradA.lador, i * 6, nod.b, 0) >= ut.d2) continue;
      if (nod.v) {
        const dv = iskrLadAvstand2(tradA.lador, i * 6, nod.v.b, 0), dh = iskrLadAvstand2(tradA.lador, i * 6, nod.h.b, 0);
        if (dv < dh) stack.push(nod.h, nod.v); else stack.push(nod.v, nod.h);
        continue;
      }
      for (let m = nod.fran; m < nod.till; m++) {
        const jj = tradB.ordning[m];
        if (iskrLadAvstand2(tradA.lador, i * 6, tradB.lador, jj * 6) >= ut.d2) continue;
        if (!trianglar.has(jj)) trianglar.set(jj, triangel(B, jj));
        const y = trianglar.get(jj), hb = [y.a, y.b, y.c];
        for (const h of ha) { y.closestPointToPoint(h, q); prova(h, q); }
        for (const h of hb) { x.closestPointToPoint(h, q); prova(q, h); }
        for (let e = 0; e < 3; e++) for (let f = 0; f < 3; f++) { iskrStrackor(ha[e], ha[(e + 1) % 3], hb[f], hb[(f + 1) % 3], p, q); prova(p, q); }
      }
    }
  }
  return { ...ut, avstand: Math.sqrt(ut.d2) };
}

// Punkterna p på p1–q1 och q på p2–q2 som ligger närmast varandra.
function iskrStrackor(p1, q1, p2, q2, p, q) {
  const klam = x => Math.min(1, Math.max(0, x));
  const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), w = p1.clone().sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(w), c = d1.dot(w), b = d1.dot(d2);
  let s = 0, t = 0;
  if (a > 1e-14 && e > 1e-14) {
    const n = a * e - b * b;
    s = n > 1e-14 * a * e ? klam((b * f - c * e) / n) : 0;
    t = (b * s + f) / e;
    if (t < 0) { t = 0; s = klam(-c / a); } else if (t > 1) { t = 1; s = klam((b - c) / a); }
  } else if (a > 1e-14) s = klam(-c / a);
  else if (e > 1e-14) t = klam(f / e);
  p.copy(p1).addScaledVector(d1, s);
  q.copy(p2).addScaledVector(d2, t);
}

// Ligger a inne i b? En stråle från en punkt på a korsar b:s ytor ett udda antal gånger.
async function iskrInuti(a, b) {
  const T = _isf.varld.THREE;
  const [ta, tb] = await Promise.all([iskrTrianglar(a), iskrTrianglar(b)]);
  if (!ta.tri.length || !tb.tri.length || !tb.lada.containsBox(ta.lada)) return false;
  const p = new T.Vector3().fromArray(ta.tri, 0);
  const strale = new T.Ray(p, new T.Vector3(0.5773, 0.5871, 0.5674).normalize());
  const q = [new T.Vector3(), new T.Vector3(), new T.Vector3()], traff = new T.Vector3();
  let antal = 0;
  for (let i = 0; i < tb.tri.length; i += 9) {
    if (strale.intersectTriangle(q[0].fromArray(tb.tri, i), q[1].fromArray(tb.tri, i + 3), q[2].fromArray(tb.tri, i + 6), false, traff)) antal++;
  }
  return antal % 2 === 1;
}

// Skärningslinjerna mellan två triangelmängder: [x1,y1,z1, x2,y2,z2, …].
// Två trianglar skär varandra längs den sträcka där deras kanter går genom den
// andra triangeln. Trianglar i samma plan (ytor som bara ligger an) räknas inte.
function iskrTriSkarning(A, B) {
  const ut = [];
  const { rot, lador, ordning } = iskrTrad(B);
  if (!rot) return ut;
  const lada = [0, 0, 0, 0, 0, 0], punkter = [], stack = [];
  let prov = 0;
  for (let i = 0; i < A.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      lada[k] = Math.min(A[i + k], A[i + 3 + k], A[i + 6 + k]);
      lada[k + 3] = Math.max(A[i + k], A[i + 3 + k], A[i + 6 + k]);
    }
    stack.push(rot);
    while (stack.length) {
      const nod = stack.pop();
      if (iskrLadAvstand2(lada, 0, nod.b, 0) > 0) continue;
      if (nod.v) { stack.push(nod.v, nod.h); continue; }
      for (let m0 = nod.fran; m0 < nod.till; m0++) {
        const j = ordning[m0];
        if (iskrLadAvstand2(lada, 0, lador, j * 6) > 0) continue;
        if (++prov > ISKR_MAX_TRI_PAR) return ut;
        punkter.length = 0;
        for (let e = 0; e < 3; e++) {
          iskrKantGenom(A, i + e * 3, i + ((e + 1) % 3) * 3, B, j * 9, punkter);
          iskrKantGenom(B, j * 9 + e * 3, j * 9 + ((e + 1) % 3) * 3, A, i, punkter);
        }
        // De två punkter som ligger längst isär är sträckans ändar.
        let bast = 1e-12, p0 = -1, p1 = -1;
        for (let m = 0; m < punkter.length; m += 3) for (let n = m + 3; n < punkter.length; n += 3) {
          const d = (punkter[m] - punkter[n]) ** 2 + (punkter[m + 1] - punkter[n + 1]) ** 2 + (punkter[m + 2] - punkter[n + 2]) ** 2;
          if (d > bast) { bast = d; p0 = m; p1 = n; }
        }
        if (p0 >= 0) ut.push(punkter[p0], punkter[p0 + 1], punkter[p0 + 2], punkter[p1], punkter[p1 + 1], punkter[p1 + 2]);
      }
    }
  }
  return ut;
}

// Lägger till punkten där sträckan P[a]–P[b] går genom triangeln T[t…].
function iskrKantGenom(P, a, b, T, t, ut) {
  const ax = P[a], ay = P[a + 1], az = P[a + 2];
  const dx = P[b] - ax, dy = P[b + 1] - ay, dz = P[b + 2] - az;
  const e1x = T[t + 3] - T[t], e1y = T[t + 4] - T[t + 1], e1z = T[t + 5] - T[t + 2];
  const e2x = T[t + 6] - T[t], e2y = T[t + 7] - T[t + 1], e2z = T[t + 8] - T[t + 2];
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  const skala = Math.sqrt((dx * dx + dy * dy + dz * dz) * (e1x * e1x + e1y * e1y + e1z * e1z) * (e2x * e2x + e2y * e2y + e2z * e2z));
  if (Math.abs(det) <= 1e-9 * skala) return;
  const f = 1 / det, e = 1e-9;
  const sx = ax - T[t], sy = ay - T[t + 1], sz = az - T[t + 2];
  const u = f * (sx * hx + sy * hy + sz * hz);
  if (u < -e || u > 1 + e) return;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const w = f * (dx * qx + dy * qy + dz * qz);
  if (w < -e || u + w > 1 + e) return;
  const s = f * (e2x * qx + e2y * qy + e2z * qz);
  if (s < -e || s > 1 + e) return;
  ut.push(ax + s * dx, ay + s * dy, az + s * dz);
}

// Alla elements lådor i en modell, i visarens koordinater. Läses en gång.
function iskrLador(m) {
  if (!_isf.lador.has(m.modelId)) {
    _isf.lador.set(m.modelId, (async () => {
      const ids = await m.getItemsIdsWithGeometry();
      return { ids, boxar: await m.getBoxes(ids) };
    })());
  }
  return _isf.lador.get(m.modelId);
}

// Den troligaste krocken vid nålen när Model Coordination inte har svaret:
// det element ur en annan modell som skär nålens element närmast nålen.
async function iskrUppskatta(plats) {
  const v = _isf.varld;
  const T = v.THREE;
  const vid = new T.Box3(plats.punkt.clone(), plats.punkt.clone()).expandByScalar(ISKR_NAL_M);
  const eget = plats.localId != null ? { modelId: plats.modelId, localId: plats.localId } : null;
  // Är nålen exakt räcker det som ligger vid den, annars allt som rör elementet.
  const sok = plats.exakt || !plats.elementLada ? vid : plats.elementLada;
  const nara = [];
  for (const m of v.fm.list.values()) {
    if (_isf.dolda.has(m.modelId)) continue;
    const { ids, boxar } = await iskrLador(m);
    for (let i = 0; i < ids.length; i++) {
      const b = boxar[i];
      if (!b || !b.intersectsBox(sok) || (eget && m.modelId === eget.modelId && ids[i] === eget.localId)) continue;
      const s = b.getSize(new T.Vector3());
      nara.push({ modelId: m.modelId, localId: ids[i], d: b.distanceToPoint(plats.punkt), volym: s.x * s.y * s.z });
    }
  }
  nara.sort((a, b) => a.d - b.d || a.volym - b.volym);
  nara.length = Math.min(nara.length, ISKR_MAX_KANDIDAT);
  const forsta = eget ? [eget] : nara.slice(0, 8);
  let bast = null;
  for (const a of forsta) for (const b of nara) {
    if (b.modelId === a.modelId || (!eget && nara.indexOf(b) <= nara.indexOf(a))) continue;
    const s = await iskrSkarning(a, b).catch(() => null);
    if (!s || s.typ === 'nara') continue;
    // Närmast nålen vinner. Element som bara nuddar varandra (en kabelstege längs
    // en kanal) är sällan krocken, så de kommer efter dem som går in i varandra.
    const d = s.lada.distanceToPoint(plats.punkt) + 0.1 * s.mitt.distanceTo(plats.punkt) + (s.typ === 'skar' && s.djup < 0.002 ? 0.5 : 0);
    if (!bast || d < bast.d - 0.001) bast = { a: { modelId: a.modelId, localId: a.localId }, b: { modelId: b.modelId, localId: b.localId }, skarning: s, d };
  }
  return bast;
}

// ── Ärendets krockar i den lätta modellen ─────────────────────────────────────
// { kalla: 'mc' | 'geometri' | null, par: [{ a, b, skarning, dist, namn… }],
//   totalt, saknas, fel }
// a ritas rött och b grönt, som vänster och höger i Model Coordination. a eller
// b är null när elementet inte finns i den lätta modellen.
async function iskrKrockar(arende, lank, plats) {
  const ut = { kalla: null, par: [], totalt: 0, saknas: 0, fel: null };
  try {
    const svar = await iskrPar(arende.projektId, arende.id, lank?.details?.externalId);
    ut.totalt = svar.totalt;
    for (const p of svar.par) {
      const [a, b] = await Promise.all([iskrHitta(p.v), iskrHitta(p.h)]);
      if (!a && !b) { ut.saknas++; continue; }
      ut.par.push({ a, b, dist: p.dist, namnA: p.v.namn, namnB: p.h.namn, skarning: null });
    }
    if (ut.par.length) ut.kalla = 'mc';
  } catch (err) {
    if (_isf.varld) console.warn('Krock: Model Coordination', err);
    ut.fel = String(err.message || err).slice(0, 200);
  }
  // Hela par före halva: det som går att visa fullt ut kommer först.
  ut.par.sort((x, y) => !!(y.a && y.b) - !!(x.a && x.b));
  if (!ut.par.some(p => p.a && p.b) && plats) {
    const g = await iskrUppskatta(plats);
    if (g) return { ...ut, kalla: 'geometri', par: [{ a: g.a, b: g.b, dist: null, namnA: '', namnB: '', skarning: g.skarning }] };
  }
  return ut;
}

// Krockens plats räknas ut först när den ska visas.
async function iskrPlats(par) {
  if (!par.skarning) {
    if (par.a && par.b) par.skarning = await iskrSkarning(par.a, par.b);
    else {
      const e = par.a || par.b;
      const lada = await _isf.varld.fm.list.get(e.modelId).getMergedBox([e.localId]);
      par.skarning = { typ: 'halv', lada, mitt: lada.getCenter(new _isf.varld.THREE.Vector3()) };
    }
  }
  return par.skarning;
}
