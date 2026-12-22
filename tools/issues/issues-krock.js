// issues-krock.js — elementen i ett ärende, och hur de ligger mot varandra nu.
//
// Verktyget följer upp krockar som redan har ett ärende: är de lösta eller inte?
// Det letar aldrig efter krockar (Mahdi, 2026-12-22). Elementen kommer därför
// bara från ärendet självt:
//   1. Clashgruppen. Ett ärende som skapats ur en krock i Model Coordination är
//      kopplat till en clashgrupp. Clashkörningens resultatfiler säger vilka två
//      objekt det gäller (vänster och höger), och egenskapskatalogen (Model
//      Properties) översätter dem till elementens GlobalId eller UniqueId.
//   2. En BCF-fil (issues-bcf.js), som anger elementen direkt.
//   3. Annars elementet som ärendets nål sitter på.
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
const ISKR_VILA_MS     = 3 * 60e3; // så länge vilar frågorna när Autodesk har nekat (403, 429)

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
  const bcf = ibcfArende(arendeId);
  if (bcf) return Promise.resolve(ibcfPar(bcf));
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

// Revits ElementId ur ett UniqueId, eller ur en BCF-fil som anger numret som det är.
function iskrRevitId(ext) {
  if (/^\d{3,12}$/.test(ext || '')) return Number(ext);
  const hex = /^[0-9a-f]{8}-.*-([0-9a-f]{8})$/i.exec(ext || '')?.[1];
  return hex ? parseInt(hex, 16) : null;
}

// Revits nummer är bara unikt inom sin fil. Är elementet borttaget kan samma nummer
// finnas i en annan fil, och då visas fel element. Numret godtas därför bara i IFC:n
// som hör till Revit-filen: samma filnamn, eller en där filens element redan har
// hittats med GlobalId. Svarar med ett prov för modell-id, eller null.
async function iskrRattFil(sida) {
  const stammar = new Set(sida.filer || []);
  if (sida.lineage) {
    const kanda = isvLasVal(`isf-revit-ifc:${_isf.projektId}`, {})[sida.lineage] || [];
    if (kanda.length) return id => kanda.includes(id);
    stammar.add(await isfFilstam(_isf.projektId, sida.lineage));
  } else if (sida.guid ? stammar.size !== 1 : !stammar.size) {
    // En BCF säger inte vilken fil ett element hör till. Anger den ett IfcGuid som
    // inte finns kvar är elementet troligen borttaget: då räcker numret bara om
    // filen handlar om en enda modell.
    return sida.guid ? null : () => true;
  }
  return id => stammar.has(isfStam(_isf.laddade.get(id)?.namn));
}

// Har elementet en egen form? En våning, en trappa eller en sammansatt del har det ofta
// inte, bara dess delar. Då går det inte att säga hur det ligger mot något annat.
async function iskrHarForm(el) {
  return !(await _isf.varld.fm.list.get(el.modelId).getMergedBox([el.localId])).isEmpty();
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
  const revitId = iskrRevitId(sida.ext);
  if (!revitId) return null;
  const rattFil = await iskrRattFil(sida);
  if (!rattFil) return null;
  const tag = new RegExp(`^${revitId}$`);
  const traffar = [];
  for (const m of modeller) {
    const ids = await m.getItemsByQuery({ attributes: { queries: [{ name: /^Tag$/, value: tag }] } }).catch(() => []);
    for (const id of ids) traffar.push({ modelId: m.modelId, localId: id, viaTag: true });
    if (traffar.length > 1) return null;
  }
  return traffar[0] && rattFil(traffar[0].modelId) ? traffar[0] : null;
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
// { tri: Float64Array (9 tal per triangel), lada: hela elementets låda, kroppar }
async function iskrTrianglar(el, lada = null) {
  const v = _isf.varld;
  const T = v.THREE;
  const m = v.fm.list.get(el.modelId);
  const [delar] = await m.getItemsGeometry([el.localId]);
  m.object.updateMatrixWorld(true);
  const ut = [], kroppar = [], hel = new T.Box3();
  const p = [new T.Vector3(), new T.Vector3(), new T.Vector3()], b = new T.Box3();
  for (const d of delar || []) {
    if (!d?.positions || !d.indices) continue;
    kroppar.push(ut.length);
    const matris = m.object.matrixWorld.clone().multiply(d.transform);
    for (let i = 0; i + 2 < d.indices.length; i += 3) {
      b.makeEmpty();
      for (let k = 0; k < 3; k++) b.expandByPoint(p[k].fromArray(d.positions, d.indices[i + k] * 3).applyMatrix4(matris));
      hel.union(b);
      if (lada && !b.intersectsBox(lada)) continue;
      ut.push(p[0].x, p[0].y, p[0].z, p[1].x, p[1].y, p[1].z, p[2].x, p[2].y, p[2].z);
    }
  }
  // kroppar: var i tri varje kropp börjar. Ett element kan ha flera.
  return { tri: Float64Array.from(ut), lada: hel, kroppar };
}

// Linjerna där två elements ytor möts. Svar:
//   { typ: 'skar',  linjer, lada, mitt, djupt }  ytorna möts. djupt = elementen går in
//                                          i varandra, annars nuddar de bara
//   { typ: 'inuti', lada, mitt }           det ena ligger helt inne i det andra
//   { typ: 'nara',  lada, mitt, avstand }  de rör inte varandra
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
      const djupt = iskrGenom(linjer) || iskrDelarVolym(ta, tb, linjer, ...await Promise.all([iskrTrianglar(a), iskrTrianglar(b)]));
      if (djupt) return { typ: 'skar', linjer, lada, mitt: lada.getCenter(new T.Vector3()), djupt };
      // Nuddar de bara kan en annan kropp i elementet ändå ligga helt inne i det andra.
      const inne = await iskrInuti(a, b) || await iskrInuti(b, a);
      if (inne) return { typ: 'inuti', lada: inne, mitt: inne.getCenter(new T.Vector3()) };
      return { typ: 'skar', linjer, lada, mitt: lada.getCenter(new T.Vector3()), djupt };
    }
    const inne = await iskrInuti(a, b) || await iskrInuti(b, a);
    if (inne) return { typ: 'inuti', lada: inne, mitt: inne.getCenter(new T.Vector3()) };
  }
  const n = await iskrNarmast(a, b, la, lb);
  const lada = new T.Box3().setFromPoints([n.pa, n.pb]);
  return { typ: 'nara', lada, mitt: lada.getCenter(new T.Vector3()), avstand: n.avstand, hogst: Math.sqrt(n.d2) };
}

// ── Går de in i varandra, eller nuddar de bara? ───────────────────────────────
// Lådornas mått säger inget när elementen ligger snett. Två prov, som inte beror
// på hur elementen är vridna:
//   iskrGenom       en sammanhängande linje, minst ISKR_DJUP_M lång, där båda ytorna
//                   fortsätter minst så långt på var sida om varandra. Fångar också
//                   ett rör rakt genom en tunn plåt.
//   iskrDelarVolym  en kula med diametern ISKR_DJUP_M ryms inne i båda elementen.
//                   Fångar dubbletter, delar i liv med varandra och täta nät.
const ISKR_DJUP_M = 0.002;

function iskrGenom(linjer) {
  // Bitarna som hänger ihop: ändar i samma ruta, i två förskjutna rutnät.
  const rot = new Map(), hitta = x => { while (rot.get(x) !== x) x = rot.get(x); return x; };
  const lador = [];
  const bitar = linjer.genom.map(i => {
    const p = linjer.slice(i, i + 6), nycklar = [];
    for (const o of [0, 3]) for (const f of [0, 0.5]) nycklar.push(`${f}|${[0, 1, 2].map(k => Math.round(p[o + k] * 1e4 + f)).join()}`);
    for (const n of nycklar) if (!rot.has(n)) rot.set(n, n);
    for (const n of nycklar.slice(1)) rot.set(hitta(n), hitta(nycklar[0]));
    return { p, nyckel: nycklar[0] };
  });
  const per = new Map();
  for (const { p, nyckel } of bitar) {
    const k = hitta(nyckel);
    if (!per.has(k)) { per.set(k, [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]); lador.push(per.get(k)); }
    const b = per.get(k);
    p.forEach((x, i) => { b[i % 3] = Math.min(b[i % 3], x); b[i % 3 + 3] = Math.max(b[i % 3 + 3], x); });
  }
  return lador.some(b => Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) >= ISKR_DJUP_M);
}

const ISKR_KULOR = 4000;   // så många lägen provas som mest

// ta och tb är trianglarna där lådorna möts, ha och hb hela elementen.
function iskrDelarVolym(ta, tb, linjer, ha, hb) {
  const r = ISKR_DJUP_M / 2, T = _isf.varld.THREE;
  const A = iskrTrad(ha.tri), B = iskrTrad(hb.tri);
  const prova = p => iskrFrittFran(p, ha.tri, A, r * 0.98) && iskrFrittFran(p, hb.tri, B, r * 0.98) && iskrInneI(p, ha) && iskrInneI(p, hb);
  const q = [new T.Vector3(), new T.Vector3(), new T.Vector3()], n = new T.Vector3(), m = new T.Vector3(), p = new T.Vector3();
  // Strax innanför ytorna: mitt på trianglarna och nära deras hörn.
  for (const { tri } of [ta, tb]) {
    const antal = tri.length / 9, steg = Math.max(1, Math.ceil(antal / (ISKR_KULOR / 16)));
    for (let i = 0; i < antal; i += steg) {
      for (let k = 0; k < 3; k++) q[k].fromArray(tri, i * 9 + k * 3);
      m.copy(q[0]).add(q[1]).add(q[2]).divideScalar(3);
      n.copy(q[1]).sub(q[0]).cross(p.copy(q[2]).sub(q[0])).normalize();
      if (!n.lengthSq()) continue;
      for (const h of [null, ...q]) for (const tecken of [-1, 1]) {
        p.copy(m);
        if (h) p.lerp(h, Math.max(0, 1 - 4 * r / Math.max(m.distanceTo(h), 4 * r)));
        if (prova(p.addScaledVector(n, tecken * r))) return true;
      }
    }
  }
  // Runt linjerna där ytorna möts.
  const bitar = linjer.length / 6, hopp = Math.max(1, Math.ceil(bitar / (ISKR_KULOR / 26)));
  for (let i = 0; i < bitar; i += hopp) {
    m.fromArray(linjer, i * 6).add(p.fromArray(linjer, i * 6 + 3)).multiplyScalar(0.5);
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      if ((x || y || z) && prova(p.set(x, y, z).multiplyScalar(r * 1.5).add(m))) return true;
    }
  }
  return false;
}

// Är det minst r från punkten till närmaste yta?
function iskrFrittFran(p, tri, trad, r) {
  const T = _isf.varld.THREE, lada = [p.x, p.y, p.z, p.x, p.y, p.z], stack = trad.rot ? [trad.rot] : [];
  const t = new T.Triangle(), q = new T.Vector3();
  while (stack.length) {
    const nod = stack.pop();
    if (iskrLadAvstand2(lada, 0, nod.b, 0) >= r * r) continue;
    if (nod.v) { stack.push(nod.v, nod.h); continue; }
    for (let i = nod.fran; i < nod.till; i++) {
      const j = trad.ordning[i] * 9;
      t.a.fromArray(tri, j); t.b.fromArray(tri, j + 3); t.c.fromArray(tri, j + 6);
      if (t.closestPointToPoint(p, q).distanceToSquared(p) < r * r) return false;
    }
  }
  return true;
}

// Ligger punkten inne i någon av elementets kroppar? En stråle inifrån går ut genom
// ytan ett udda antal gånger. Tre strålar får rösta, om en råkar träffa en kant.
function iskrInneI(p, { tri, kroppar }) {
  const T = _isf.varld.THREE;
  const q = [new T.Vector3(), new T.Vector3(), new T.Vector3()], traff = new T.Vector3();
  const stralar = [[0.5773, 0.5871, 0.5674], [-0.31, 0.83, 0.4637], [0.72, -0.2113, -0.661]].map(r => new T.Ray(p, new T.Vector3(...r).normalize()));
  return kroppar.some((fran, k) => {
    const till = kroppar[k + 1] ?? tri.length, antal = [0, 0, 0];
    for (let i = fran; i < till; i += 9) {
      q[0].fromArray(tri, i); q[1].fromArray(tri, i + 3); q[2].fromArray(tri, i + 6);
      stralar.forEach((s, n) => { if (s.intersectTriangle(q[0], q[1], q[2], false, traff)) antal[n]++; });
    }
    return antal.filter(x => x % 2).length >= 2;
  });
}

// Elementets lösa skal (delar som inte hänger ihop): en triangel ur varje och dess låda.
function iskrSkal({ tri, kroppar }) {
  const T = _isf.varld.THREE, ut = [], p = new T.Vector3();
  kroppar.forEach((fran, k) => {
    const till = kroppar[k + 1] ?? tri.length, rot = new Map();
    const hitta = x => { while (rot.get(x) !== x) { rot.set(x, rot.get(rot.get(x))); x = rot.get(x); } return x; };
    const nyckel = i => `${Math.round(tri[i] * 1e4)},${Math.round(tri[i + 1] * 1e4)},${Math.round(tri[i + 2] * 1e4)}`;
    for (let i = fran; i < till; i += 9) {
      const n = [0, 3, 6].map(o => nyckel(i + o));
      for (const x of n) if (!rot.has(x)) rot.set(x, x);
      rot.set(hitta(n[1]), hitta(n[0]));
      rot.set(hitta(n[2]), hitta(n[0]));
    }
    const per = new Map();
    for (let i = fran; i < till; i += 9) {
      const r = hitta(nyckel(i));
      if (!per.has(r)) { per.set(r, { i, lada: new T.Box3() }); ut.push(per.get(r)); }
      for (const o of [0, 3, 6]) per.get(r).lada.expandByPoint(p.fromArray(tri, i + o));
    }
  });
  return ut;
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
  for (const { i, lada } of iskrSkal(ta)) {
    if (!tb.lada.clone().expandByScalar(1e-4).containsBox(lada)) continue;
    const p = new T.Vector3();
    for (const o of [0, 3, 6]) p.add(new T.Vector3().fromArray(ta.tri, i + o));
    if (iskrInneI(p.divideScalar(3), tb)) return lada;
  }
  return null;
}

// Skärningslinjerna mellan två triangelmängder: [x1,y1,z1, x2,y2,z2, …].
// Två trianglar skär varandra längs den sträcka där deras kanter går genom den
// andra triangeln. Trianglar i samma plan (ytor som bara ligger an) räknas inte.
function iskrTriSkarning(A, B) {
  const ut = [];
  ut.genom = [];   // var i ut linjerna börjar där ytorna korsar varandra rejält (iskrGenom)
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
        if (p0 >= 0 && Math.min(iskrBadaSidor(A, i, B, j * 9), iskrBadaSidor(B, j * 9, A, i)) >= ISKR_DJUP_M) ut.genom.push(ut.length);
        if (p0 >= 0) ut.push(punkter[p0], punkter[p0 + 1], punkter[p0 + 2], punkter[p1], punkter[p1 + 1], punkter[p1 + 2]);
      }
    }
  }
  return ut;
}

// Lägger till punkten där sträckan P[a]–P[b] går genom triangeln T[t…].
// Hur långt triangeln i P når på båda sidor om planet genom triangeln i T (det minsta av dem).
function iskrBadaSidor(P, a, T, t) {
  const e1x = T[t + 3] - T[t], e1y = T[t + 4] - T[t + 1], e1z = T[t + 5] - T[t + 2];
  const e2x = T[t + 6] - T[t], e2y = T[t + 7] - T[t + 1], e2z = T[t + 8] - T[t + 2];
  const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
  const l = Math.hypot(nx, ny, nz) || 1;
  let min = Infinity, max = -Infinity;
  for (let k = 0; k < 9; k += 3) {
    const d = ((P[a + k] - T[t]) * nx + (P[a + k + 1] - T[t + 1]) * ny + (P[a + k + 2] - T[t + 2]) * nz) / l;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return Math.min(max, -min);
}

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

// ── Ärendets krockar i den lätta modellen ─────────────────────────────────────
// { kalla: 'mc' | 'bcf' | 'nal' | null, par: [{ a, b, skarning, dist, namn… }],
//   totalt, saknas, fel }
// a ritas rött och b grönt, som vänster och höger i Model Coordination. a eller
// b är null när elementet inte finns i den lätta modellen.
async function iskrKrockar(arende, lank, plats) {
  if (lank?.bcf) return ibcfKrockar(arende, lank.bcf);
  const ut = { kalla: null, par: [], totalt: 0, saknas: 0, fel: null };
  try {
    const svar = await iskrPar(arende.projektId, arende.id, lank?.details?.externalId);
    ut.totalt = svar.totalt;
    for (const p of svar.par) {
      let [a, b] = await Promise.all([iskrHitta(p.v), iskrHitta(p.h)]);
      if (!a && !b) { ut.saknas++; continue; }
      const formlost = (a && !await iskrHarForm(a)) || (b && !await iskrHarForm(b));
      if (formlost) { if (a && !await iskrHarForm(a)) a = null; if (b && !await iskrHarForm(b)) b = null; }
      if (!a && !b) { ut.saknas++; ut.formlost = true; continue; }
      ut.par.push({ a, b, dist: p.dist, namnA: p.v.namn, namnB: p.h.namn, filA: p.v.lineage, filB: p.h.lineage, formlost, skarning: null });
    }
    if (ut.par.length) ut.kalla = 'mc';
  } catch (err) {
    if (_isf.varld) console.warn('Krock: Model Coordination', err);
    ut.fel = String(err.message || err).slice(0, 200);
  }
  // Hela par före halva: det som går att visa fullt ut kommer först.
  ut.par.sort((x, y) => !!(y.a && y.b) - !!(x.a && x.b));
  if (!ut.par.length && plats?.localId != null && await iskrHarForm(plats)) {
    ut.kalla = 'nal';
    ut.par.push({ a: { modelId: plats.modelId, localId: plats.localId }, b: null, dist: null, namnA: '', namnB: '', skarning: null });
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
