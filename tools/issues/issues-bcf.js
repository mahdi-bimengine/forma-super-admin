// issues-bcf.js — följer upp ärenden ur en BCF-fil i stället för ur Autodesks API.
//
// ACC kan exportera ärenden som BCF. Filen läses bara i webbläsaren: inget ur den
// skickas eller sparas någonstans. Den lätta modellen läses som vanligt ur
// projektets mappar, så varken Issues eller Model Coordination frågas.
//
// Vad Autodesk uppger att exporten innehåller: kommentarer, bilder, valda element
// och kameran, för RVT- och IFC-modeller. BCF-versionen, koordinaterna och om båda
// elementen följer med står inte i deras dokumentation, och är inte provat mot en
// riktig fil (2026-12-22). Därför:
//   - Elementen hittas med sitt IfcGuid, annars Revits nummer (AuthoringToolId).
//     Platsen räknas ut ur deras egna ytor och beror inte på filens koordinater.
//   - Kamera och snitt används bara när koordinaterna har kontrollerats: ibcfBas
//     provar hur de kan vara skrivna och väljer det sätt där kamerorna faktiskt
//     tittar på ärendenas element.
//   - Knappen Kontroll visar hur mycket som stämmer, bara som antal.

const _ibcf = {
  pid:     null,        // projektet som var öppet när filen lästes
  filer:   0,           // antal lästa filer
  version: '',
  arenden: [],          // samma form som isNormalisera ger
  poster:  new Map(),   // ärende-id → posten ur filen (ibcfTolka)
  fel:     [],
  laddar:  false,
  sok:     '',
  bas:     null,        // { variant, andel, provade } eller null, se ibcfBas
  hittade: new Map(),   // ärende-id → { antal, svar }: se ibcfHittade
  krockar: new Map(),   // ärende-id → { antal, svar }: elementen. antal = _isf.modellNr då
  kontroll: null,       // text
};

const IBCF_MAX_PAR_AV = 6;    // fler element än så visas utan par och omdöme
const IBCF_MAX_PAR_MS = 4000; // så länge räknas paren innan det första visas
const IBCF_MAX_DELAR = 200;   // element per ärende som slås upp
const IBCF_FOT       = 0.3048;

function ibcfVisas() {
  return _is.yta === 'bcf' && _ibcf.arenden.length > 0;
}

function ibcfArende(id) {
  return _ibcf.poster.get(id) || null;
}

function ibcfStang() {
  for (const p of _ibcf.poster.values()) {
    const d = _isv.detaljer.get(p.id);
    if (d?.bild) URL.revokeObjectURL(d.bild);
    _isv.detaljer.delete(p.id);
    _isv.arenden.delete(p.id);
    _isf.platser.delete(p.id);
    _isf.krockar.delete(p.id);
  }
  if (_ibcf.poster.has(_isv.aktiv?.id)) { _isv.aktiv = null; _isv.lank = null; _isv.status = ''; isfRensaArende(); }
  Object.assign(_ibcf, { pid: null, filer: 0, version: '', arenden: [], poster: new Map(), fel: [], sok: '', bas: null, hittade: new Map(), krockar: new Map(), kontroll: null });
  if (_is.yta === 'bcf') _is.yta = 'start';
}

// ── Läsa filen ────────────────────────────────────────────────────────────────

function ibcfValjFil() {
  const val = document.createElement('input');
  val.type = 'file';
  val.accept = '.bcf,.bcfzip,.zip';
  val.multiple = true;
  val.addEventListener('change', () => { if (val.files.length) ibcfOppna([...val.files]); });
  val.click();
}

async function ibcfOppna(filer) {
  if (_ibcf.laddar) return;
  _ibcf.laddar = true;
  const poster = new Map(), fel = [];
  let version = '';
  try {
    for (const f of filer) {
      const trasiga = [];
      try { version = await ibcfLasZip(await JSZip.loadAsync(f), poster, trasiga) || version; }
      catch { fel.push('Filen gick inte att läsa. Är det en BCF-fil?'); }
      if (trasiga.length) fel.push(`${trasiga.length} ${trasiga.length === 1 ? 'ärende' : 'ärenden'} i filen gick inte att läsa och visas inte (${[...new Set(trasiga)].join(', ').slice(0, 120)}).`);
    }
  } finally { _ibcf.laddar = false; }
  if (!poster.size) { alert(fel[0] || 'Filen innehåller inga BCF-ärenden.'); return; }
  ibcfStang();
  const pid = _currentProject.id;
  const p = { id: pid, accId: isAccId(pid), namn: _currentProject.attributes?.name || '', namnRegister: new Map(), typNamn: new Map(), platser: new Map(), listval: new Map() };
  let nr = 0;
  for (const post of poster.values()) {
    nr++;
    const a = isNormalisera({ id: post.id, displayId: post.nr || `B${nr}`, title: post.rubrik, status: post.status, createdAt: post.skapat, dueDate: post.forfaller, updatedAt: post.andrat, commentCount: post.kommentarer.length }, p);
    Object.assign(a, { typ: post.typ, tilldelad: post.tilldelad, skapadAv: post.skapadAv, statusText: post.statusText });
    _ibcf.arenden.push(a);
    _ibcf.poster.set(post.id, post);
    _isv.arenden.set(post.id, { bcf: post, urn: '', details: {} });
  }
  Object.assign(_ibcf, { pid, filer: filer.length, version, fel });
  _is.yta = 'bcf';
  _is.valjProjekt = false;
  _isv.projektId = pid;
  _isv.aktiv = null;
  _isv.lank = null;
  _isv.pa = true;
  isRita();
  if (_isf.varld && _isf.projektId === pid && !_isf.laddar) { await ibcfKartlagg(pid); isvRitaRad(); }
  else isfVisaProjekt(pid);
}

// En BCF-fil är en zip med en mapp per ärende. Ligger det BCF-filer i zip-filen
// läses de också. Svarar med BCF-versionen.
async function ibcfLasZip(zip, poster, fel, djup = 0) {
  const filer = ibcfFiler(zip);
  let version = '';
  const v = filer.namn.find(n => /(^|\/)bcf\.version$/i.test(n));
  if (v) try { version = ibcfXml(await filer.text(v)).getAttribute('VersionId') || ''; } catch { /* anges som okänd */ }
  // Ett trasigt ärende hoppas över, de andra läses.
  for (const n of filer.namn.filter(n => /(^|\/)markup\.bcf$/i.test(n))) {
    try {
      const post = await ibcfTolka(filer, n);
      poster.set(post.id, post);
    } catch (err) { fel.push(String(err.message || err)); }
  }
  if (djup < 2) for (const n of filer.namn.filter(n => /\.(bcf|bcfzip|zip)$/i.test(n) && !/(^|\/)markup\.bcf$/i.test(n))) {
    try { version = await ibcfLasZip(await JSZip.loadAsync(await filer.post(n).async('blob')), poster, fel, djup + 1) || version; }
    catch (err) { fel.push(String(err.message || err)); }
  }
  return version;
}

// Filerna i zip-filen. Vissa program skriver sökvägarna med \ eller med andra stora
// och små bokstäver än i hänvisningarna.
function ibcfFiler(zip) {
  const norm = n => n.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
  const per = new Map(), namn = [];
  for (const [n, f] of Object.entries(zip.files)) if (!f.dir) { per.set(norm(n), f); namn.push(n.replace(/\\/g, '/')); }
  const post = n => per.get(norm(n)) || null;
  return { namn, post, text: async n => ibcfAvkoda(await post(n).async('uint8array')) };
}

// XML-text i UTF-8 eller UTF-16, med eller utan markering i början.
function ibcfAvkoda(b) {
  const kod = (b[0] === 0xFF && b[1] === 0xFE) || (b[0] === 0x3C && b[1] === 0) ? 'utf-16le'
    : (b[0] === 0xFE && b[1] === 0xFF) || (b[0] === 0 && b[1] === 0x3C) ? 'utf-16be' : 'utf-8';
  return new TextDecoder(kod).decode(b);
}

function ibcfXml(text) {
  const dok = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ''), 'application/xml');
  if (dok.getElementsByTagName('parsererror').length) throw new Error('trasig XML');
  return dok.documentElement;
}

// Barn med namnet, oavsett namnrymd. Flera namn går nedåt i trädet.
function ibcfBarn(el, ...vag) {
  let nu = [el].filter(Boolean);
  for (const namn of vag) nu = nu.flatMap(e => [...e.children].filter(c => c.localName === namn));
  return nu;
}

function ibcfText(el, ...vag) {
  return ibcfBarn(el, ...vag)[0]?.textContent.trim() || '';
}

function ibcfPunkt(el) {
  const p = ['X', 'Y', 'Z'].map(k => parseFloat(ibcfText(el, k)));
  return el && p.every(Number.isFinite) ? p : null;
}

// Ett ärende: BCF 2.0, 2.1 och 3.0 lägger samma uppgifter på lite olika ställen.
async function ibcfTolka(zip, markup) {
  const mapp = markup.slice(0, -'markup.bcf'.length);
  const rot = ibcfXml(await zip.text(markup));
  const t = ibcfBarn(rot, 'Topic')[0];
  if (!t) throw new Error('ärendet saknar innehåll');
  const statusText = t.getAttribute('TopicStatus') || '';
  // Id och nummer hamnar i sidans kod: bara ofarliga tecken släpps in.
  const rent = x => String(x || '').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60);
  const post = {
    id:          `bcf:${rent(t.getAttribute('Guid')) || rent(mapp) || Math.random().toString(36).slice(2)}`,
    nr:          rent(t.getAttribute('ServerAssignedId')),
    rubrik:      ibcfText(t, 'Title') || 'Utan rubrik',
    typ:         t.getAttribute('TopicType') || '',
    statusText,
    status:      ibcfStatus(statusText),
    beskrivning: ibcfText(t, 'Description'),
    skapat:      ibcfText(t, 'CreationDate'),
    andrat:      ibcfText(t, 'ModifiedDate'),
    forfaller:   ibcfText(t, 'DueDate'),
    skapadAv:    ibcfText(t, 'CreationAuthor'),
    tilldelad:   ibcfText(t, 'AssignedTo'),
    kommentarer: [...ibcfBarn(rot, 'Comment'), ...ibcfBarn(t, 'Comments', 'Comment')].map(k => ({
      av: ibcfText(k, 'Author'), tid: ibcfText(k, 'Date').slice(0, 16).replace('T', ' '), text: ibcfText(k, 'Comment'),
    })).filter(k => k.text).sort((a, b) => a.tid.localeCompare(b.tid)),
    // Modellfilernas namn, för att ladda rätt modeller först.
    filer:       [...ibcfBarn(rot, 'Header', 'File'), ...ibcfBarn(rot, 'Header', 'Files', 'File')].map(f => isfStam(ibcfText(f, 'Filename'))).filter(Boolean),
    delar:       [],     // elementen: { guid, ext, namn, lineage }
    kamera:      null,   // { oga, riktning, fov, orto } i filens koordinater
    snitt:       [],     // [{ punkt, riktning }] i filens koordinater
    bild:        null,   // zip-posten
  };
  // Vyerna. Den första med element gäller, annars den första med kamera.
  const vyer = [...ibcfBarn(rot, 'Viewpoints').filter(v => ibcfBarn(v, 'Viewpoint').length || ibcfBarn(v, 'Snapshot').length), ...ibcfBarn(t, 'Viewpoints', 'ViewPoint')]
    .map((v, i) => ({ fil: ibcfText(v, 'Viewpoint'), bild: ibcfText(v, 'Snapshot'), index: parseInt(ibcfText(v, 'Index'), 10) || 0, i }))
    .sort((a, b) => a.index - b.index || a.i - b.i);
  if (!vyer.length) vyer.push({ fil: 'viewpoint.bcfv', bild: 'snapshot.png' });
  let vald = null;
  for (const v of vyer) {
    let vy = { delar: [], kamera: null, snitt: [] };
    if (v.fil && zip.post(mapp + v.fil)) try { vy = ibcfVy(ibcfXml(await zip.text(mapp + v.fil))); } catch { post.trasigVy = true; }
    if (!vald || (!vald.vy.delar.length && vy.delar.length) || (!vald.vy.kamera && !vald.vy.delar.length && vy.kamera)) vald = { v, vy };
  }
  Object.assign(post, vald.vy);
  for (const d of post.delar) d.filer = post.filer;   // se iskrRattFil
  post.bild = [vald.v, ...vyer].map(v => v.bild && zip.post(mapp + v.bild)).find(Boolean) || null;
  return post;
}

function ibcfStatus(text) {
  const s = text.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (IS_STATUS[s]) return s;
  return Object.keys(IS_STATUS).find(k => IS_STATUS[k].label.toLowerCase() === text.trim().toLowerCase()) || 'open';
}

function ibcfVy(rot) {
  const k = ibcfBarn(rot, 'Components')[0];
  // De valda elementen, annars de färgade. Att ett element bara är synligt säger inte
  // att ärendet handlar om det.
  const kandidater = [
    ibcfBarn(k, 'Selection', 'Component'),
    ibcfBarn(k, 'Component').filter(c => !/^(false|0)$/i.test(c.getAttribute('Selected') || '')),
    [...ibcfBarn(k, 'Coloring', 'Color', 'Component'), ...ibcfBarn(k, 'Coloring', 'Color', 'Components', 'Component')],
  ];
  const sett = new Set(), delar = [];
  for (const c of kandidater.find(l => l.length) || []) {
    const d = { guid: c.getAttribute('IfcGuid') || null, ext: ibcfText(c, 'AuthoringToolId'), namn: '', lineage: null };
    if (!isfArIfcGuid(d.guid)) d.guid = null;
    const nyckel = d.guid || d.ext;
    if (!nyckel || sett.has(nyckel)) continue;
    sett.add(nyckel);
    delar.push(d);
  }
  const persp = ibcfBarn(rot, 'PerspectiveCamera')[0], kam = persp || ibcfBarn(rot, 'OrthogonalCamera')[0];
  const oga = ibcfPunkt(ibcfBarn(kam, 'CameraViewPoint')[0]), riktning = ibcfPunkt(ibcfBarn(kam, 'CameraDirection')[0]);
  return {
    delar,
    kamera: oga && riktning && Math.hypot(...riktning) > 1e-9
      ? { oga, riktning, fov: parseFloat(ibcfText(persp, 'FieldOfView')) || null, orto: !persp } : null,
    snitt: ibcfBarn(rot, 'ClippingPlanes', 'ClippingPlane')
      .map(s => ({ punkt: ibcfPunkt(ibcfBarn(s, 'Location')[0]), riktning: ibcfPunkt(ibcfBarn(s, 'Direction')[0]) }))
      .filter(s => s.punkt && s.riktning && Math.hypot(...s.riktning) > 1e-9),
  };
}

async function ibcfLasDetaljer(post, d) {
  d.beskrivning = post.beskrivning;
  d.kommentarer = post.kommentarer;
  try { if (post.bild) d.bild = URL.createObjectURL(await post.bild.async('blob')); } catch { /* visas utan bild */ }
  d.laddar = false;
}

// ── Elementen i den lätta modellen ────────────────────────────────────────────

// Paren för laddningsordningen (isfForsokTidigt), i samma form som iskrPar.
function ibcfPar(post) {
  const [v, ...ovriga] = post.delar;
  return { par: !v ? [] : ovriga.length ? ovriga.slice(0, 5).map(h => ({ v, h, dist: null })) : [{ v, h: v, dist: null }], totalt: post.delar.length };
}

// Ärendets element, två och två, och hur de ligger mot varandra nu. Bara element
// som filen anger jämförs. Anger den fler än två visas de par som ligger intill
// varandra, annars det par som är närmast.
// Ärendets element som finns i den lätta modellen, med sina lådor. Går fort: ytorna
// räknas inte på. { hittade: [{ modelId, localId, lada }], saknas, osaker, formlost }
async function ibcfHittade(post) {
  const v = _isf.varld, antal = _isf.modellNr, sparat = _ibcf.hittade.get(post.id);
  if (sparat?.antal === antal) return sparat.svar;
  const ut = { hittade: [], saknas: 0, osaker: false, formlost: false };
  for (const d of post.delar.slice(0, IBCF_MAX_DELAR)) {
    const el = await iskrHitta(d);
    if (!el) { ut.saknas++; if (d.osaker) ut.osaker = true; continue; }
    if (ut.hittade.some(h => h.modelId === el.modelId && h.localId === el.localId)) continue;
    const lada = await v.fm.list.get(el.modelId).getMergedBox([el.localId]);
    if (lada.isEmpty()) { ut.formlost = true; continue; }
    ut.hittade.push({ ...el, lada });
  }
  if (_isf.varld === v && _isf.modellNr === antal) _ibcf.hittade.set(post.id, { antal, svar: ut });
  return ut;
}

function ibcfLadAvstand(a, b) {
  return Math.sqrt(iskrLadAvstand2([...a.min.toArray(), ...a.max.toArray()], 0, [...b.min.toArray(), ...b.max.toArray()], 0));
}

async function ibcfKrockar(arende, post) {
  const v = _isf.varld, antal = _isf.modellNr, sparat = _ibcf.krockar.get(post.id);
  if (sparat?.antal === antal) return sparat.svar;
  const ut = { kalla: 'bcf', par: [], totalt: 0, saknas: 0, fel: null, trasigVy: !!post.trasigVy && !post.delar.length };
  const { hittade, saknas, osaker, formlost } = await ibcfHittade(post);
  Object.assign(ut, { saknas, osaker, formlost });
  const el = h => ({ modelId: h.modelId, localId: h.localId });
  const par = (a, b, skarning = null) => ({ a: el(a), b: b && el(b), saknad: !b && ut.saknas > 0, formlost: !b && formlost, osaker: !b && !!ut.osaker, dist: null, namnA: '', namnB: '', skarning });
  if (hittade.length === 1) ut.par.push(par(hittade[0], null));
  else if (hittade.length === 2) ut.par.push(par(...hittade));
  else if (hittade.length > IBCF_MAX_PAR_AV) {
    // Så många att det inte går att veta vilka som hör ihop: alla visas, utan omdöme.
    const lada = hittade.reduce((l, h) => l.union(h.lada), hittade[0].lada.clone());
    ut.par.push({ ...par(hittade[0], null, { typ: 'halv', lada, mitt: lada.getCenter(new v.THREE.Vector3()) }), flera: hittade.map(el) });
  } else if (hittade.length) {
    // Alla par. De som går in i varandra först. Bara par vars lådor möts räknas
    // direkt, och i högst IBCF_MAX_PAR_MS; de andra räknas när de visas (iskrPlats).
    const alla = hittade.flatMap((a, i) => hittade.slice(i + 1).map(b => ({ p: par(a, b), a, b, d: ibcfLadAvstand(a.lada, b.lada) }))).sort((x, y) => x.d - y.d);
    const start = performance.now();
    for (const x of alla) {
      if (x.d > 0) break;
      if (performance.now() - start > IBCF_MAX_PAR_MS) { ut.oraknat = true; break; }
      x.p.skarning = await iskrSkarning(x.a, x.b);
    }
    // Går in i varandra, nuddar eller oklart, isär.
    const grad = ({ p, d }) => !p.skarning ? (isfSammaPlats(p.a.modelId, p.b.modelId) === 'ja' ? 2 + d : 1) : ({ in: 0, nuddar: 1, oklart: 1 })[iskrOmdome(p)] ?? 2 + p.skarning.hogst;
    ut.par = alla.sort((x, y) => grad(x) - grad(y)).map(x => x.p);
  }
  ut.totalt = ut.par.length || post.delar.length;
  if (post.delar.length > 2) ut.notis = [
    `BCF-filen anger ${post.delar.length} element.`,
    hittade.length < post.delar.length ? `${hittade.length} av dem kan visas.` : '',
    post.delar.length > IBCF_MAX_DELAR ? `Bara de första ${IBCF_MAX_DELAR} har slagits upp.` : '',
    hittade.length > IBCF_MAX_PAR_AV || hittade.length < 3 ? '' : ut.oraknat ? 'Alla par visas. Gå igenom dem: alla hann inte räknas innan listan ordnades.' : 'Alla par visas, de som går in i varandra först.',
  ].filter(Boolean).join(' ');
  if (_isf.varld === v && _isf.modellNr === antal) _ibcf.krockar.set(post.id, { antal, svar: ut });
  return ut;
}

// Var ärendet sitter, i samma form som isfPlacera svarar.
async function ibcfPlacera(post) {
  const krock = await ibcfKrockar(null, post);
  const par = krock.par[0];
  const bas = await ibcfBas();
  if (!par) {
    // Inget element att visa: platsen kan ändå visas om koordinaterna är
    // kontrollerade med andra ärenden. Ett eller två kan stämma av en slump.
    const kamera = bas?.provade >= 3 && ibcfKamera(post, bas);
    if (!kamera) return null;
    const punkt = kamera.oga.clone().add(kamera.mal.clone().sub(kamera.oga).normalize().multiplyScalar(5));
    return { modelId: null, localId: null, punkt, elementLada: null, kamera, exakt: false, vyOk: true, snitt: ibcfSnitt(post, bas, punkt), baraVy: true };
  }
  const s = await iskrPlats(par);
  let kamera = bas && ibcfKamera(post, bas);
  let punkt = s.mitt.clone();
  if (kamera && s.typ === 'halv') {
    // Ett långt element: stället som kameran tittar på.
    punkt = ibcfNarmastBlicken(s.lada, kamera);
    s.mitt.copy(punkt);
  }
  // Tittar just det här ärendets kamera någon annanstans används den inte.
  if (kamera && ibcfVinkel(kamera, punkt) > ibcfHalvVinkel(kamera)) kamera = null;
  return { modelId: par.a.modelId, localId: par.a.localId, punkt, elementLada: null, kamera, exakt: false, vyOk: !!kamera, snitt: kamera ? ibcfSnitt(post, bas, punkt) : [] };
}

// ── Koordinaterna ─────────────────────────────────────────────────────────────
// BCF ska ha meter i modellens världskoordinater. Om Autodesk räknar med
// georeferensen eller skriver i filens enhet eller fot är inte känt, så alla sätt
// provas mot elementen (isfFranAutodesk har samma varianter för ärendenas nålar).
const IBCF_VARIANTER = [
  { namn: 'meter, filens egna koordinater',      meter: true,  utanKarta: true },
  { namn: 'meter, med georeferens',              meter: true,  kartaMeter: false },
  { namn: 'meter, med georeferens i meter',      meter: true,  kartaMeter: true },
  { namn: 'filens enhet, egna koordinater',      meter: false, utanKarta: true },
  { namn: 'filens enhet, med georeferens',       meter: false, kartaMeter: false },
  { namn: 'filens enhet, georeferens i meter',   meter: false, kartaMeter: true },
  { namn: 'fot, filens egna koordinater',        meter: true,  skala: IBCF_FOT, utanKarta: true },
  { namn: 'fot, med georeferens',                meter: true,  skala: IBCF_FOT, kartaMeter: false },
  { namn: 'fot, med georeferens i meter',        meter: true,  skala: IBCF_FOT, kartaMeter: true },
];
const IBCF_PROVA = 40;   // ärenden som används för att avgöra koordinaterna

function ibcfTillVisare(p, bas) {
  const m = _isf.varld.fm.list.get(bas.fil.ifc.itemId);
  return m ? isfFranAutodesk(p.map(x => x * (bas.variant.skala || 1)), null, bas.fil, m, bas.variant) : null;
}

function ibcfKamera(post, bas) {
  if (!post.kamera) return null;
  const { oga, riktning, fov, orto } = post.kamera;
  // Riktningen som en punkt en meter bort, så att den följer med i samma omräkning.
  const steg = (bas.variant.skala ? 1 / bas.variant.skala : bas.variant.meter ? 1 : 1 / (bas.fil.ifc.enhet || 1)) / Math.hypot(...riktning);
  const o = ibcfTillVisare(oga, bas), m = ibcfTillVisare(oga.map((x, i) => x + riktning[i] * steg), bas);
  return o && m && o.distanceTo(m) > 1e-6 ? { oga: o, mal: m, fov, orto } : null;
}

// BCF:s riktning pekar mot sidan som är bortskuren, three.js behåller sidan
// normalen pekar mot. Skulle ärendets plats skäras bort provas omvänt tecken.
// Stämmer inget av dem används inget av snitten.
function ibcfSnitt(post, bas, punkt) {
  const plan = post.snitt.map(s => {
    const l = Math.hypot(...s.riktning);
    const p = ibcfTillVisare(s.punkt, bas), q = ibcfTillVisare(s.punkt.map((x, i) => x + s.riktning[i] / l), bas);
    return p && q && p.distanceTo(q) > 1e-9 ? { punkt: p, normal: p.clone().sub(q).normalize() } : null;
  });
  if (plan.some(p => !p)) return [];
  const kvar = tecken => plan.every(p => tecken * p.normal.dot(punkt.clone().sub(p.punkt)) >= -ISF_SNITT_SLACK_M);
  if (kvar(1)) return plan;
  if (kvar(-1)) return plan.map(p => ({ ...p, normal: p.normal.negate() }));
  return [];
}

// Punkten i lådan som ligger närmast kamerans blicklinje.
function ibcfNarmastBlicken(lada, kamera) {
  const r = kamera.mal.clone().sub(kamera.oga).normalize(), p = lada.getCenter(kamera.oga.clone()), q = p.clone();
  for (let i = 0; i < 60; i++) {
    q.copy(kamera.oga).addScaledVector(r, Math.max(0, p.clone().sub(kamera.oga).dot(r)));
    const forra = p.clone();
    if (lada.clampPoint(q, p).distanceTo(forra) < 1e-4) break;
  }
  return p;
}

// Vinkeln mellan blicken och punkten, i radianer. Bakom kameran ger mer än 90°.
function ibcfVinkel(kamera, punkt) {
  return kamera.mal.clone().sub(kamera.oga).angleTo(punkt.clone().sub(kamera.oga));
}

function ibcfHalvVinkel(kamera) {
  return (kamera.orto ? 45 : Math.min(60, (kamera.fov || 60) / 2 * 1.5)) * Math.PI / 180;
}

// Väljer hur koordinaterna är skrivna: det sätt där flest kameror tittar på sitt
// ärendes element. Svaret gäller hela filen, och räknas om när modellerna ändras.
// Lådan där de två element som ligger närmast varandra möts. Har ärendet bara ett
// känt element är det hela dess låda.
function ibcfMotet(hittade) {
  if (hittade.length === 1) return { lada: hittade[0].lada, ensam: true };
  let bast = null;
  hittade.forEach((a, i) => hittade.slice(i + 1).forEach(b => { const d = ibcfLadAvstand(a.lada, b.lada); if (!bast || d < bast.d) bast = { a: a.lada, b: b.lada, d }; }));
  const { a, b } = bast, lada = a.clone();
  // Snittet av lådorna, eller gapet mellan dem där de inte når varandra.
  for (const k of ['x', 'y', 'z']) {
    const lo = Math.max(a.min[k], b.min[k]), hi = Math.min(a.max[k], b.max[k]);
    lada.min[k] = Math.min(lo, hi);
    lada.max[k] = Math.max(lo, hi);
  }
  return { lada, ensam: false };
}

async function ibcfBas() {
  const v = _isf.varld, antal = _isf.modellNr;
  if (_ibcf.bas?.antal === antal) return _ibcf.bas.variant ? _ibcf.bas : null;
  const alla = [..._ibcf.poster.values()].filter(p => p.kamera && p.delar.length);
  const steg = Math.max(1, alla.length / IBCF_PROVA);
  let prov = [];
  for (let i = 0; i < alla.length; i += steg) {
    const post = alla[Math.floor(i)];
    // Bara lådorna: att räkna på ytorna i så många ärenden tar för lång tid.
    const { hittade } = await ibcfHittade(post);
    if (_isf.varld !== v) return null;
    if (!hittade.length || hittade.length > IBCF_MAX_PAR_AV) continue;
    // Helst ett element ur en fil med georeferens: den säger var filen ligger på kartan.
    const filer = hittade.map(h => ilmFiler(_isf.projektId).find(f => f.ifc.itemId === h.modelId));
    const nr = Math.max(0, filer.findIndex(f => f && isfKarta(f.ifc)));
    // Element i filer som inte går att lägga mot varandra möts inte där lådorna gör det.
    const samma = hittade.filter(h => isfSammaPlats(h.modelId, hittade[nr].modelId) === 'ja');
    if (filer[nr]) prov.push({ post, fil: filer[nr], ...ibcfMotet(samma) });
  }
  if (prov.some(p => isfKarta(p.fil.ifc))) prov = prov.filter(p => isfKarta(p.fil.ifc));
  // Snävt, så att kameror som råkar titta åt rätt håll inte räcker.
  const grans = (prov.length < 3 ? 15 : 25) * Math.PI / 180;
  let bast = null;
  for (const [i, variant] of IBCF_VARIANTER.entries()) {
    let ratt = 0, vinklar = 0, ser = 0;
    for (const { post, fil, lada, ensam } of prov) {
      const kamera = ibcfKamera(post, { variant, fil });
      if (!kamera) continue;
      // Är bara ett element känt räcker det att kameran ser någon del av det.
      const p = ensam ? ibcfNarmastBlicken(lada, kamera) : lada.getCenter(kamera.oga.clone());
      const vinkel = ibcfVinkel(kamera, p), avstand = kamera.oga.distanceTo(p);
      if (vinkel <= ibcfHalvVinkel(kamera)) ser++;
      if (vinkel <= grans && avstand < 300) { ratt++; vinklar += vinkel; }
    }
    if (!ratt) continue;
    const andel = ratt / prov.length, poang = andel * 10 - vinklar / ratt * 2 - i * 0.01;
    if (!bast || poang > bast.poang) bast = { variant, andel, ratt, ser, poang };
  }
  const godkand = bast && (prov.length < 3 ? bast.andel === 1 : bast.andel >= 0.6);
  _ibcf.bas = { antal, provade: prov.length, ratt: bast?.ratt || 0, ser: bast?.ser || 0, variant: godkand ? bast.variant : null, fil: prov[0]?.fil };
  return godkand ? _ibcf.bas : null;
}

// ── Listan: finns elementen i den lätta modellen? ─────────────────────────────

// Slår upp alla ärendens element på en gång, en sökning per modell.
async function ibcfKartlagg(pid) {
  const v = _isf.varld;
  if (!v || _ibcf.pid !== pid) return;
  const poster = [..._ibcf.poster.values()];
  const delar = poster.flatMap(p => p.delar.map(d => ({ d, guider: iskrGuider(d) })));
  for (const x of delar) x.d.finns = null;
  const lista = [...new Set(delar.flatMap(x => x.guider))];
  if (lista.length) for (const m of [...v.fm.list.values()]) {
    const ids = await m.getLocalIdsByGuids(lista).catch(() => []);
    const har = new Set(lista.filter((g, i) => ids[i] != null));
    for (const x of delar) if (!x.d.finns && x.guider.some(g => har.has(g))) x.d.finns = 'guid';
  }
  if (_isf.varld !== v || _ibcf.pid !== pid) return;
  for (const p of poster) if (p.delar.length) {
    // Revits nummer söks först vid klick: det går långsammare.
    _isf.lage.set(p.id, p.delar.some(d => d.finns) ? 'ja' : p.delar.some(d => iskrRevitId(d.ext)) ? 'kanske' : p.kamera ? 'borta' : 'nej');
  }
}

// ── Kontrollen ────────────────────────────────────────────────────────────────
// Säger hur filen stämmer mot den lätta modellen, bara som antal. Inget ur
// ärendena (rubriker, namn, id:n) finns med, så texten går att skicka vidare.

async function ibcfKontrollera() {
  if (_ibcf.kontroll === '…') return;
  if (_isf.laddar || !isfHarModell()) { alert('Vänta tills modellen har laddats.'); return; }
  _ibcf.kontroll = '…';
  isRita();
  try {
    const v = _isf.varld, poster = [..._ibcf.poster.values()], n = f => poster.filter(f).length;
    const bas = await ibcfBas();
    const lagen = { in: 0, nuddar: 0, isar: 0, oklart: 0 }, hittade = [0, 0, 0];
    let medKamera = 0, serElementet = 0, elGuid = 0, elNummer = 0, elSaknas = 0, medSnitt = 0;
    for (const post of poster) {
      for (const d of post.delar) {
        const e = await iskrHitta(d);
        if (!e) elSaknas++; else if (e.viaTag) elNummer++; else elGuid++;
      }
      const par = (await ibcfKrockar(null, post)).par[0];
      if (_isf.varld !== v) return;
      hittade[!par ? 0 : par.b || par.flera ? 2 : 1]++;
      if (!par) continue;
      const s = await iskrPlats(par);
      if (par.b) lagen[iskrOmdome(par)]++;
      if (!post.kamera) continue;
      medKamera++;
      const plats = bas && await ibcfPlacera(post);
      if (plats?.kamera) serElementet++;
      if (plats?.snitt.length) medSnitt++;
    }
    const grupper = [..._isf.laddade.values()].map(x => x.grupp);
    _ibcf.kontroll = [
      `BCF-version: ${_ibcf.version || 'anges inte'}. Ärenden: ${poster.length}.`,
      `Ärenden med 0 element: ${n(p => !p.delar.length)}, 1 element: ${n(p => p.delar.length === 1)}, 2 element: ${n(p => p.delar.length === 2)}, fler: ${n(p => p.delar.length > 2)}.`,
      `Element i filen: ${poster.reduce((s, p) => s + p.delar.length, 0)}. Hittade med IfcGuid eller UniqueId: ${elGuid}, med Revits nummer: ${elNummer}, hittades inte: ${elSaknas}.`,
      `Ärenden där minst två element hittades: ${hittade[2]}, bara ett: ${hittade[1]}, inget: ${hittade[0]}.`,
      `Av dem med två: går in i varandra ${lagen.in}, nuddar ${lagen.nuddar}, går inte in i varandra ${lagen.isar}, går inte att avgöra ${lagen.oklart}.`,
      `Med kamera: ${n(p => p.kamera)}. Med snitt: ${n(p => p.snitt.length)}. Med bild: ${n(p => p.bild)}.`,
      `Koordinater: ${bas ? bas.variant.namn : 'gick inte att bekräfta, så filens kameror och snitt används inte'} (av ${_ibcf.bas.provade} provade kameror ser ${_ibcf.bas.ser} sitt element, ${_ibcf.bas.ratt} nära mitten av bilden${bas && bas.provade < 3 ? ', för få för att vara säkert' : ''}).`,
      `Kameran används i ${serElementet} av ${medKamera} ärenden med element, snittet i ${medSnitt}.`,
      `Modeller laddade: ${v.fm.list.size}. Med georeferens: ${grupper.filter(g => g === 0).length}, långt från de andra: ${grupper.filter(g => g > 0).length}, utan: ${grupper.filter(g => g === -1).length}. Alla georeferenser lika: ${isfKartRam().lika ? 'ja' : 'nej'}.`,
    ].join('\n');
  } catch (err) {
    _ibcf.kontroll = `Kontrollen avbröts: ${String(err.message || err).slice(0, 160)}`;
  }
  if (ibcfVisas()) isRita();
}

function ibcfKopieraKontroll() {
  navigator.clipboard?.writeText(_ibcf.kontroll);
}

// ── Rendering ─────────────────────────────────────────────────────────────────

function ibcfFlikHtml() {
  if (!_ibcf.arenden.length) return '';
  return `<button onclick="isSattYta('bcf')" class="ml-2 px-3 py-1.5 text-xs font-medium rounded ${ibcfVisas() ? 'bg-ads-blue text-white' : 'bg-ads-gray text-ads-muted hover:text-ads-text'}">BCF (${_ibcf.arenden.length})</button>`;
}

function ibcfSok(text) {
  _ibcf.sok = text;
  document.getElementById('ibcf-rader').innerHTML = ibcfRaderHtml();
  isvRitaRadlagen();
}

function ibcfRaderHtml() {
  const q = _ibcf.sok.trim().toLowerCase();
  const rader = _ibcf.arenden.filter(a => !q || [a.nr, a.rubrik, a.typ, a.statusText, a.tilldelad].some(t => String(t || '').toLowerCase().includes(q)));
  return rader.map(a => `
    <tr data-id="${vkEsc(a.id)}" ${isvRadAttr(a)} class="border-t border-ads-border/60 hover:bg-ads-gray/40">
      <td class="pl-3 pr-2 py-1.5 font-mono text-xs text-ads-muted">${vkEsc(a.nr)}</td>
      <td class="px-2 py-1.5">${vkEsc(a.rubrik)}</td>
      <td class="px-2 py-1.5 whitespace-nowrap"><span class="inline-block w-2 h-2 rounded-full mr-1.5" style="background:${IS_STATUS[a.status].farg}"></span>${vkEsc(a.statusText || isStatusLabel(a.status))}</td>
      <td class="px-2 py-1.5">${vkEsc(a.typ)}</td>
      <td class="px-2 py-1.5">${vkEsc(a.tilldelad)}</td>
      <td class="px-2 py-1.5 whitespace-nowrap">${vkEsc(a.skapat)}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="p-8 text-center text-sm text-ads-muted">Inga ärenden matchar sökningen.</td></tr>';
}

function ibcfHtml() {
  const k = _ibcf.kontroll;
  return `
    <div class="px-5 py-3">
      <div class="flex items-center gap-3 flex-wrap mb-2 text-xs">
        <span class="text-ads-muted">${_ibcf.arenden.length} ärenden ur BCF-fil. De visar läget när filen exporterades, och ändras i ACC.</span>
        <div class="flex-1"></div>
        <input type="search" placeholder="Sök ärende…" value="${vkEsc(_ibcf.sok)}" oninput="ibcfSok(this.value)"
               class="w-56 px-2.5 py-1.5 border border-ads-border rounded focus:outline-none focus:ring-1 focus:ring-ads-blue" />
        ${bhKnapp('ibcfKontrollera()', k === '…' ? 'Kontrollerar…' : 'Kontroll', `title="Hur filen stämmer mot modellen, bara som antal" ${k === '…' ? 'disabled' : ''}`)}
        ${bhKnapp('ibcfStang(); isRita()', 'Stäng filen')}
      </div>
      ${_ibcf.fel.map(f => `<div class="mb-2 p-2 rounded border border-red-200 bg-red-50 text-xs text-red-800">${vkEsc(f)}</div>`).join('')}
      ${k && k !== '…' ? `
        <div class="mb-3 p-3 bg-white border border-ads-border rounded text-xs">
          <div class="flex items-center gap-3 mb-1"><b>Kontroll</b><span class="text-ads-muted">Innehåller bara antal, inga namn eller texter ur ärendena.</span>
            <div class="flex-1"></div><button onclick="ibcfKopieraKontroll()" class="text-ads-blue hover:underline">Kopiera</button></div>
          <pre id="ibcf-kontroll" class="whitespace-pre-wrap font-sans">${vkEsc(k)}</pre>
        </div>` : ''}
      <table class="w-full text-sm bg-white border border-ads-border">
        <thead class="text-[11px] text-ads-muted text-left bg-ads-gray/60"><tr>
          ${['Nr', 'Rubrik', 'Status', 'Typ', 'Tilldelad', 'Skapat'].map(t => `<th class="px-2 py-1.5 font-medium first:pl-3">${t}</th>`).join('')}</tr></thead>
        <tbody id="ibcf-rader">${ibcfRaderHtml()}</tbody>
      </table>
    </div>`;
}
