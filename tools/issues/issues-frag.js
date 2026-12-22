// issues-frag.js — den lätta modellen under ärendelistan, byggd på That Opens
// Fragments (docs/PLAN-FRAGMENTS.md).
//
// Biblioteken (three, @thatopen/components, @thatopen/fragments, web-ifc,
// @thatopen/components-front för mätning) är ES-moduler från CDN med fasta
// versioner i import map:en i index.html. De laddas först när modellen visas,
// med dynamisk import() från det här vanliga skriptet. En misslyckad
// modulladdning kommer webbläsaren ihåg för sidan, så import map:en måste vara
// komplett från början (provat 2026-11-06).
//
// Visaren (en That Open-"värld": scen, kamera, renderare) skapas i #isv-visare,
// som ligger i panelens bestående ruta (_isv.ruta) och flyttas med vid varje
// omritning. Storleken följs med en ResizeObserver.
//
// Projektets modell är en .frag per IFC (issues-lattmodell.js). De laddas med
// IFC-filens lineage som modell-id, så att ett ärendes linkedDocuments.urn
// pekar rätt på modellen (del 4). Fragments flyttar varje modell nära origo och
// lägger dem rätt mot den första (autoCoordinate). .frag-filerna sparas i
// webbläsaren (IndexedDB, nyckel = filens versions-id i ACC), så en andra
// öppning hämtar inget.
//
// Det klickade ärendets egna modeller laddas först och vyn går dit så snart de är
// inne; resten kommer efter. Det snittet skär bort hoppar Fragments över helt.
//
// Hör ihop med:
//   issues-krock.js       vilka element som krockar och exakt var
//   issues-krock-vy.js    färgerna, skärningslinjen och kortet uppe till vänster
//   issues-snitt.js       snittlådan och snittplanen som går att dra
//   issues-kontroller.js  verktygsraden, vykuben, högerklicksmenyn och Stor vy

const _isf = {
  bibliotek: null,   // löfte om { THREE, OBC, FRAGS }
  front:     null,   // löfte om @thatopen/components-front (mätning), laddas vid behov
  startar:   null,   // löfte om världen, medan den startas och sedan
  varld:     null,   // { components, world, fm, behallare, observer, THREE, OBC, FRAGS }
  projektId: null,   // projektet vars modell visas
  fel:       null,   // text om visaren inte gick att starta
  db:        null,   // löfte om webbläsarens modellcache (isfCacheDb)
  modellNr:  0,         // räknas upp varje gång en modell laddas eller tas bort
  kartRam:   null,      // se isfKartRam: hur filerna ligger mot varandra på kartan
  laddade:   new Map(), // modell-id (IFC-lineage) → { versionId, namn, koord, grupp, farg (den som är lagd på) }
  vantar:    false,     // ett ärende klickades medan modellerna laddades: gå dit efteråt
  dolda:     new Set(), // modell-id som användaren har dolt (per webbläsare och projekt, isf-dolda:<id>)
  doldaElement: new Map(), // modell-id → Set med element som användaren har dolt
  isolerade: null,      // modell-id → Set med element som visas ensamma, eller null
  isolerNr:  0,
  laddar:    false,
  laddaIgen: false,
  laddning:  null,   // { klara, totalt, namn } medan modeller hämtas
  laddFel:   [],     // texter om modeller som inte gick att ladda
  // Verktygen.
  snittArende: null, // { lada } eller { plan }: snittet ärendet öppnades med (isfAterstallSnitt)
  snittRort: false,  // användaren har ändrat snittet sedan dess
  mat:       false,
  egenskaper: isvLasVal('isf-egenskaper', false),
  vald:      null,   // { modelId, localId }
  // Ärendena i modellen (isfGaTillArende).
  platser:   new Map(), // ärende-id → plats (isfPlacera) eller null; töms när modellerna ändras
  lage:      new Map(), // ärende-id → 'ja' | 'nej': finns ärendets modell eller element i den lätta modellen
  markor:    null,      // nålen i scenen
  markorSkala: 0.045,
  tidigt:    { arende: null },   // isfForsokTidigt
  flogTill:  null,      // punkten vyn senast gick till av sig själv
  kameraRort: false,    // användaren har flyttat kameran sedan dess
  arendePlan: false,    // planen uppifrån visas (knappen Plan); aldrig första vyn, nollställs vid nytt ärende
  omgivning: isvLasVal('isf-omgivning', 'tona'),   // 'visa' | 'tona' | 'dolj': allt utom elementen som krockar
  krockar:   new Map(), // ärende-id → löfte om krockarna (iskrKrockar); töms när modellerna ändras
};

// Vyn vid ett ärende (docs/SPEC-ARENDEVISARE.md, Mahdi 2026-11-10). Mått i meter.
const ISF_RUM_M      = 6;    // utan sparat snitt skärs en låda så här långt åt varje håll (rummet, 12 m)
const ISF_PLAN_OVER_M = 1.2; // planens snitt ligger så här högt över ärendet, som en planritning (Mahdi, 2026-11-09)
const ISF_PLAN_RADIE_M = 15; // planen visar ungefär så här långt runt ärendet; zooma ut för hela våningen
const ISF_MARKOR = 0.045, ISF_MARKOR_LITEN = 0.018;   // markörens storlek på skärmen
const ISF_NARA_M     = 3.5;  // utan sparad kamera ryms ungefär så här mycket runt krocken i bilden
const ISF_EXAKT_M    = 0.5;  // en omräknad nål längre än så från sitt element räknas som fel
const ISF_SNITT_SLACK_M = 0.5; // ett sparat snitt får inte skära bort ärendets punkt med mer än så

const ISF_VALD_FARG = '#0696D7';
// Markeringen på en modell med en blå färg nära ISF_VALD_FARG (finns i paletten).
const ISF_VALD_FARG_BLA_MODELL = '#F59E0B';

function isfValdFarg(modelId) {
  const farg = _isf.laddade.get(modelId)?.farg;
  if (!farg) return ISF_VALD_FARG;
  const a = parseInt(farg.slice(1), 16), b = parseInt(ISF_VALD_FARG.slice(1), 16);
  const d = Math.hypot(((a >> 16) & 255) - ((b >> 16) & 255), ((a >> 8) & 255) - ((b >> 8) & 255), (a & 255) - (b & 255));
  return d < 120 ? ISF_VALD_FARG_BLA_MODELL : ISF_VALD_FARG;
}

function isfBibliotek() {
  if (!_isf.bibliotek) {
    _isf.bibliotek = Promise.all([import('three'), import('@thatopen/components'), import('@thatopen/fragments')])
      .then(([THREE, OBC, FRAGS]) => ({ THREE, OBC, FRAGS }));
    _isf.bibliotek.catch(() => { _isf.bibliotek = null; });
  }
  return _isf.bibliotek;
}

function isfFront() {
  if (!_isf.front) {
    _isf.front = import('@thatopen/components-front');
    _isf.front.catch(() => { _isf.front = null; });
  }
  return _isf.front;
}

let _isfStartNr = 0;

// Startar visaren en gång per öppnad panel.
function isfStarta() {
  if (_isf.startar) return _isf.startar;
  const behallare = document.getElementById('isv-visare');
  if (!behallare) return Promise.reject(new Error('Modellrutan är stängd.'));
  _isf.fel = null;
  // Stängs rutan och öppnas igen medan visaren startar gäller bara den sista starten.
  const nr = ++_isfStartNr;
  _isf.startar = (async () => {
    const { THREE, OBC, FRAGS } = await isfBibliotek();
    if (nr !== _isfStartNr) throw new Error('Modellrutan stängdes.');
    const components = new OBC.Components();
    const world = components.get(OBC.Worlds).create();
    world.scene = new OBC.SimpleScene(components);
    world.scene.setup();
    world.scene.three.background = null;   // rutans egen toning syns bakom modellen
    behallare.style.background = 'linear-gradient(#fdfdfe, #d9e0e8)';
    world.renderer = new OBC.SimpleRenderer(components, behallare);
    world.camera = new OBC.OrthoPerspectiveCamera(components);
    components.init();
    isfStallInMusen(world.camera.controls);
    await world.camera.controls.setLookAt(25, 18, 25, 0, 0, 0, false);
    components.get(OBC.Raycasters).get(world);

    const fm = components.get(OBC.FragmentsManager);
    fm.init(await OBC.FragmentsManager.getWorker());
    if (nr !== _isfStartNr) { components.dispose(); behallare.replaceChildren(); throw new Error('Modellrutan stängdes.'); }
    // Fragments ritar bara det som syns; efter en kamerarörelse räknas det om.
    world.camera.controls.addEventListener('rest', () => isfUppdatera());
    fm.list.onItemSet.add(({ value: model }) => {
      model.useCamera(world.camera.three);
      // Det som ligger utanför snittet hämtas och ritas inte alls.
      model.useClippingPlanes(world.renderer.clippingPlanes);
      world.scene.three.add(model.object);
      fm.core.update(true);
    });

    const observer = new ResizeObserver(() => {
      if (!behallare.clientWidth || !behallare.clientHeight) return;
      isfUpplosning(_isf.varld || { world, behallare });
      world.renderer.resize();
      world.camera.updateAspect?.();
      _isf.varld?.etiketter?.storlek();
      _isf.varld?.rita();
    });
    observer.observe(behallare);
    _isf.varld = { components, world, fm, behallare, observer, THREE, OBC, FRAGS, over: new THREE.Scene(), rita: () => {} };
    isfUpplosning(_isf.varld);
    world.renderer.resize();
    isfRitaVidBehov(_isf.varld);
    isfOverlagg(_isf.varld);
    issKopplaMus(behallare);
    isfKopplaMus(behallare);
    const kub = document.getElementById('isf-kub');
    if (kub) iskoSkapaKub(kub);
    return _isf.varld;
  })();
  _isf.startar.catch(err => {
    if (nr !== _isfStartNr) return;
    console.warn('Modellvisaren', err);
    _isf.startar = null;
    _isf.fel = `Modellvisaren kunde inte starta: ${String(err.message || err).slice(0, 160)}`;
    isvRitaRad();
  });
  return _isf.startar;
}

// Bilden ritas bara när något ändras: kameran, snittet, musen eller modellen.
// Fragments lägger in geometri en stund efter en ändring, så det ritas vidare i
// två sekunder, och därefter två gånger i sekunden som skydd. En stillastående
// modell belastar alltså varken grafikkort eller batteri.
const ISF_RITA_EFTER_MS = 2000;

function isfRitaVidBehov(v) {
  let till = 0, senast = 0, forra = 0, tunga = 0;
  v.rita = () => { till = performance.now() + ISF_RITA_EFTER_MS; };
  v.world.renderer.mode = v.OBC.RendererMode.MANUAL;
  v.world.camera.controls.addEventListener('update', v.rita);
  v.world.camera.controls.addEventListener('controlstart', () => { _isf.kameraRort = true; });
  for (const h of ['pointerdown', 'pointermove', 'wheel']) v.behallare.addEventListener(h, v.rita, { passive: true });
  const varv = nu => {
    if (_isf.varld !== v) return;
    // Hinner datorn inte med medan bilden rör sig sänks upplösningen.
    if (nu < till) tunga = nu - forra > 60 ? tunga + 1 : Math.max(0, tunga - 1);
    forra = nu;
    if (tunga > 25 && !v.lagUpplosning) { v.lagUpplosning = true; isfUpplosning(v); v.world.renderer.resize(); }
    if (nu < till || nu - senast > 500) { v.world.renderer.needsUpdate = true; senast = nu; }
    requestAnimationFrame(varv);
  };
  v.rita();
  requestAnimationFrame(varv);
}

// Bilden ritas med dubbel upplösning och skalas ner av webbläsaren. Kanterna blir
// mjuka, och nedtoningen (Fragments ritar var fjärde bildpunkt) blir en jämn
// genomskinlighet i stället för ett raster. För stora skärmar och långsamma
// datorer räcker skärmens egen upplösning.
const ISF_MAX_PUNKTER = 9e6;

function isfUpplosning(v) {
  const dpr = window.devicePixelRatio || 1;
  const yta = v.behallare.clientWidth * v.behallare.clientHeight;
  const dubbel = !v.lagUpplosning && yta * (2 * dpr) ** 2 <= ISF_MAX_PUNKTER;
  v.world.renderer.three.setPixelRatio(dubbel ? 2 * dpr : Math.min(dpr, 2));
}

// Överlagret: handtag, krockens kanter och markören ritas i ett eget varv ovanpå
// modellen, utan modellens snitt. (Det som ändå ska klippas har egna plan.)
function isfOverlagg(v) {
  const r = v.world.renderer;
  // Ett ljus som följer kameran, så att ytor vända mot den aldrig blir svarta.
  const ljus = new v.THREE.DirectionalLight('#ffffff', 1.1);
  v.world.scene.three.add(ljus, ljus.target, new v.THREE.HemisphereLight('#ffffff', '#aab4bf', 0.9));
  r.onBeforeUpdate.add(() => {
    const kam = v.world.camera.three;
    const fram = kam.getWorldDirection(new v.THREE.Vector3());
    const sida = new v.THREE.Vector3(1, 0, 0).applyQuaternion(kam.quaternion);
    ljus.position.copy(kam.position).addScaledVector(sida, -20).add(new v.THREE.Vector3(0, 25, 0));
    ljus.target.position.copy(kam.position).addScaledVector(fram, 60);
    issPlacera();
    iskoVridKub();
  });
  r.onAfterUpdate.add(() => {
    if (!v.over.children.length) return;
    const g = r.three;
    const { autoClear } = g, plan = g.clippingPlanes;
    g.autoClear = false;
    g.clippingPlanes = [];
    g.clearDepth();
    g.render(v.over, v.world.camera.three);
    g.autoClear = autoClear;
    g.clippingPlanes = plan;
  });
}

// Fragments räknar om vad som ska visas, och bilden ritas om.
async function isfUppdatera() {
  const v = _isf.varld;
  if (!v) return;
  v.rita();
  await v.fm.core.update(true);
  v.rita();
}

// Som isfUppdatera men högst tio gånger i sekunden, för drag i snittet.
function isfUppdateraSnart() {
  if (_isf.uppdateraTimer) return;
  _isf.uppdateraTimer = setTimeout(() => { _isf.uppdateraTimer = null; isfUppdatera(); }, 100);
}

// ── Projektets modeller ───────────────────────────────────────────────────────

// Visar projektets modell. Byts projekt tas den förra modellen bort.
async function isfVisaProjekt(projektId) {
  if (_isf.projektId && _isf.projektId !== projektId) await isfTomVisaren();
  _isf.projektId = projektId;
  _isf.dolda = new Set(isvLasVal(`isf-dolda:${projektId}`, []));
  ilmLas(projektId);
  ilmLasOm?.(projektId);
  isvRitaRad();
  try {
    await isfStarta();
  } catch { return; /* felet visas av isfStarta */ }
  isvRitaRad();
  isfLaddaProjekt(projektId);
}

// Modellens filer i projektet har ändrats (lagts till, gjorts om, tagits bort).
function isfModellAndrad(projektId) {
  if (_isf.varld && projektId === _isf.projektId && !ilmLaddar(projektId)) isfLaddaProjekt(projektId);
}

// Laddar det som saknas, tar bort det som inte längre ingår och lägger på
// modellernas färger. En körning åt gången; ändras förteckningen under tiden
// körs den en gång till. Kameran går till ärendet bara om modellerna faktiskt
// ändrades (eller ett ärende klickades under tiden), så att till exempel ett
// färgbyte inte flyttar den.
async function isfLaddaProjekt(pid) {
  if (_isf.laddar) { _isf.laddaIgen = true; return; }
  _isf.laddar = true;
  _isf.tidigt = { ...isfNyttTidigt(_isf.tidigt.arende), par: _isf.tidigt.par };
  let andrat = false;
  try {
    do {
      _isf.laddaIgen = false;
      const v = await isfStarta();
      await ilmLas(pid);
      if (_isf.projektId !== pid || _isf.varld !== v) return;
      const filer = ilmFiler(pid).filter(f => f.frag?.itemId);
      const onskade = new Map(filer.map(f => [f.ifc.itemId, f]));
      let andratNu = false;

      for (const [id, info] of [..._isf.laddade]) {
        const f = onskade.get(id);
        if (f && f.frag.versionId === info.versionId) continue;
        if (_isf.vald?.modelId === id) _isf.vald = null;
        await v.fm.core.disposeModel(id).catch(() => {});
        _iskv.malad.delete(id);
        _isf.laddade.delete(id);
        _isf.modellNr++;
        andratNu = true;
      }

      const nya = filer.filter(f => !_isf.laddade.has(f.ifc.itemId));
      const forsta = !_isf.laddade.size;
      if (forsta) _isf.kartRam = null;
      _isf.laddFel = _isf.laddFel.filter(t => !nya.some(f => t.startsWith(f.ifc.namn)));
      _isf.laddning = nya.length ? { klara: 0, totalt: nya.length, namn: '' } : null;
      // Hämtningen går parallellt (det är den som tar tid); inläsningen en i taget.
      // Vilken fil som är näst på tur avgörs varje gång, så att ett ärende som
      // klickas under tiden får sina modeller först.
      const hamtas = new Map();
      const hamta = f => {
        if (!hamtas.has(f)) { const l = isfHamtaFrag(pid, f); l.catch(() => {}); hamtas.set(f, l); }
        return hamtas.get(f);
      };
      const kvar = [...nya];
      while (kvar.length) {
        isfOrdna(kvar);
        kvar.slice(0, ISF_PARALLELLA).forEach(hamta);
        // Den första i ordningen, om inte en annan redan är framme.
        const f = isfArendetsFil(kvar[0]) ? kvar[0]
          : await Promise.race(kvar.filter(x => hamtas.has(x)).map(x => hamta(x).then(() => x, () => x)));
        kvar.splice(kvar.indexOf(f), 1);
        _isf.laddning.namn = f.ifc.namn;
        isvRitaRad();
        try {
          const bytes = await hamta(f);
          hamtas.delete(f);
          if (_isf.projektId !== pid || _isf.varld !== v) return;
          const modell = await v.fm.core.load(bytes, { modelId: f.ifc.itemId, camera: v.world.camera.three, clippingPlanes: v.world.renderer.clippingPlanes });
          // Hur långt omvandlingen flyttade modellen mot origo (web-ifc:s
          // COORDINATE_TO_ORIGIN), i meter med Y uppåt. Behövs för ärendenas nålar.
          const koord = (await modell.getCoordinates().catch(() => null))?.slice(0, 3) || [0, 0, 0];
          _isf.laddade.set(f.ifc.itemId, { versionId: f.frag.versionId, namn: f.ifc.namn, koord, farg: null, synligt: 'allt|' });
          isfPassaIn(modell, f);
          _isf.modellNr++;
          andratNu = true;
          await isfFargaModeller(pid);
          await isfForsokTidigt(pid);
        } catch (err) {
          console.warn('Modellvisaren: ladda', f.ifc.namn, err);
          _isf.laddFel.push(`${f.ifc.namn}: ${String(err.message || err).slice(0, 120)}`);
        }
        _isf.laddning.klara++;
      }
      _isf.laddning = null;
      await isfFargaModeller(pid);
      v.fm.core.update(true);
      if (andratNu) {
        // Modellerna har ändrats: ärendenas placering räknas om.
        andrat = true;
        _isf.platser.clear();
        _isf.krockar.clear();
        if (forsta && _isf.laddade.size && !_isv.aktiv) await isfVisaAllt();
      }
    } while (_isf.laddaIgen);
  } finally {
    _isf.laddar = false;
    _isf.laddning = null;
    isvRitaRad();
    // Stängdes visaren eller byttes projekt medan det laddade, och bad den nya
    // visaren om en laddning under tiden, görs den nu (annars blev den tom).
    // (Efter en vanlig körning är laddaIgen alltid falsk.)
    if (_isf.laddaIgen && _isf.varld && _isf.projektId) {
      _isf.laddaIgen = false;
      setTimeout(() => isfLaddaProjekt(_isf.projektId), 0);
    }
  }
  if (andrat) await isfKartlagg(pid);
  if (_isv.aktiv && _isv.aktiv.projektId === pid && (andrat || _isf.vantar)) {
    // Visas ärendet redan (dess modeller laddades först) flyttas inte kameran igen;
    // bara krocken räknas om, nu med alla modeller.
    const redan = !_isf.vantar && _isf.visat === _isv.aktiv.id;
    _isf.vantar = false;
    isfGaTillArende(_isv.aktiv, _isv.lank, false, redan);
  }
}

const ISF_PARALLELLA = 4;   // samtidiga hämtningar

async function isfHamtaFrag(pid, f) {
  let bytes = f.frag.versionId ? await isfCacheHamta(f.frag.versionId).catch(() => null) : null;
  if (!bytes) {
    bytes = new Uint8Array(await ilmHamtaFil(pid, f.frag.itemId, () => {}));
    if (f.frag.versionId) isfCacheSpara(f.frag.versionId, bytes).catch(() => {});
  }
  return bytes;
}

// Medan modellerna laddas: går det att visa ärendet redan? När nålens modell är
// inne går vyn dit, och när båda elementen i en krock är inne visas krocken. För
// en krock mellan Revit-filer går det inte att veta i förväg vilka IFC-filer
// elementen ligger i, så de letas upp på nytt för varje modell som läses in.
function isfNyttTidigt(arende) {
  return { arende, plats: null, krock: null, par: null, sokta: new Set(), hittade: new Set() };
}

async function isfForsokTidigt(pid) {
  const a = _isv.aktiv, t = _isf.tidigt;
  if (!a || a.projektId !== pid || !_isf.laddar || !_isf.varld || t.arende !== a.id || t.krock === a.id) return;
  // Bara GlobalId, och varje modell bara en gång: sökningen ska inte bromsa laddningen.
  const forsta = (t.par || []).slice(0, 5);
  if (forsta.length) for (const m of _isf.varld.fm.list.values()) {
    if (t.sokta.has(m.modelId)) continue;
    t.sokta.add(m.modelId);
    for (const s of forsta.flatMap(p => [p.v, p.h])) {
      if (t.hittade.has(s) || !iskrGuider(s).length) continue;
      if ((await m.getLocalIdsByGuids(iskrGuider(s)).catch(() => [])).some(x => x != null)) t.hittade.add(s);
    }
  }
  const krock = forsta.some(p => t.hittade.has(p.v) && t.hittade.has(p.h));
  if (_isv.aktiv !== a || _isf.tidigt !== t || !_isf.laddar) return;
  if (!krock && (t.plats === a.id || !isfArendetsModellerInne())) return;
  t.plats = a.id;
  if (krock) t.krock = a.id;
  _isf.vantar = false;
  _isf.platser.delete(a.id);
  _isf.krockar.delete(a.id);
  isfGaTillArende(a, _isv.lank, true, _isf.visat === a.id);
}

// Hör filen till det klickade ärendet: nålens modell, eller någon av de
// krockande modellerna när clashgruppen är läst.
function isfArendetsFil(f) {
  return !!_isv.aktiv && (f.ifc.itemId === isvLineage(_isv.lank?.urn) || !!_isf.arendetsFiler?.has(f.ifc.itemId));
}

// Ärendets filer först, sedan de minsta, så att något syns fort.
function isfOrdna(filer) {
  filer.sort((a, b) => isfArendetsFil(b) - isfArendetsFil(a) || (a.frag.storlek || 0) - (b.frag.storlek || 0));
}

// Fragments lägger modellerna rätt mot varandra efter deras egna koordinater,
// men bortser från georeferensen (IfcMapConversion). Har två filer olika
// georeferens hamnar de då fel mot varandra, fast de stämmer i Model
// Coordination. Därför läggs varje fil här, i en ram som inte beror på vilken fil
// som laddades först: filerna delas i grupper som ligger inom ISF_SAMMA_PLATS_M
// från varandra på kartan, och varje grupp får en fil som de andra räknas mot.
// Filer utan georeferens är en egen grupp, i sina egna koordinater.
const ISF_SAMMA_PLATS_M = 1e5;

// Georeferensen, eller null när den saknas eller bara är nollor (inte ifylld).
function isfKarta(ifc) {
  const k = ifc.karta;
  return k && (k.E || k.N || k.H || k.o || k.a !== 1) ? k : null;
}

// { refs: [ifc], lika }: gruppernas filer att räkna mot. lika = alla filer med
// georeferens har samma. Den vanligaste vridningen går först, så att huset står rakt.
function isfKartRam() {
  if (_isf.kartRam) return _isf.kartRam;
  const med = ilmFiler(_isf.projektId).map(f => f.ifc).filter(isfKarta);
  const vrid = ifc => Math.atan2(ifc.karta.o, ifc.karta.a).toFixed(4);
  const antal = new Map();
  for (const x of med) antal.set(vrid(x), (antal.get(vrid(x)) || 0) + 1);
  med.sort((a, b) => antal.get(vrid(b)) - antal.get(vrid(a)) || (a.itemId < b.itemId ? -1 : 1));
  const refs = [];
  for (const x of med) if (!refs.some(r => isfKartAvstand(r, x) < ISF_SAMMA_PLATS_M)) refs.push(x);
  const lika = med.every(x => isfKartAvstand(med[0], x) < 0.001 && vrid(x) === vrid(med[0]));
  return _isf.kartRam = { refs, lika, till: null };
}

function isfKartAvstand(a, b) {
  const p = [a, b].map(x => new _isf.varld.THREE.Vector3().setFromMatrixPosition(isfKartMatris(x)));
  return p[0].distanceTo(p[1]);
}

// Lägger modellen på sin plats. Gruppen sparas i _isf.laddade: 0, 1, … eller -1
// (utan georeferens).
function isfPassaIn(modell, f) {
  const T = _isf.varld.THREE, info = _isf.laddade.get(f.ifc.itemId), ram = isfKartRam();
  let D = new T.Matrix4();
  info.grupp = -1;
  if (isfKarta(f.ifc)) {
    info.grupp = ram.refs.findIndex(r => isfKartAvstand(r, f.ifc) < ISF_SAMMA_PLATS_M);
    if (info.grupp < 0) info.grupp = ram.refs.push(f.ifc) - 1;   // filen kom till efteråt
    D = isfKartMatris(ram.refs[info.grupp]).invert().multiply(isfKartMatris(f.ifc));
    if (isfKartAvstand(ram.refs[0], f.ifc) > 0.001 || Math.abs(D.elements[1]) > 1e-4) ram.lika = false;
  }
  // IFC har Z uppåt, visaren Y uppåt: (x, y, z) → (x, z, −y).
  const C = new T.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
  const M = C.clone().multiply(D).multiply(C.clone().invert()).multiply(new T.Matrix4().makeTranslation(...info.koord.map(x => -x)));
  // Den första filen hamnar vid origo, de andra flyttas lika långt.
  ram.till ||= new T.Vector3().setFromMatrixPosition(M).negate();
  M.premultiply(new T.Matrix4().makeTranslation(...ram.till.toArray()));
  M.decompose(modell.object.position, modell.object.quaternion, modell.object.scale);
  modell.object.updateMatrixWorld(true);
}

// Hur säkert ligger två modeller mot varandra? 'ja', 'antas' (den ena saknar
// georeferens men alla andra filer har samma, så den har kanske samma nollpunkt)
// eller 'nej'. Ligger de mer än ISF_ANTAS_M isär stämmer antagandet inte.
const ISF_ANTAS_M = 1e4;

function isfSammaPlats(idA, idB) {
  const a = _isf.laddade.get(idA)?.grupp, b = _isf.laddade.get(idB)?.grupp;
  if (idA === idB || a === b) return 'ja';
  if (Math.min(a, b) !== -1 || !isfKartRam().lika) return 'nej';
  const [p, q] = [idA, idB].map(id => _isf.varld.fm.list.get(id)?.box);
  return p && q && ibcfLadAvstand(p, q) < ISF_ANTAS_M ? 'antas' : 'nej';
}

// IFC-filens koordinater (meter) → kartans (meter). Kartans tal står i filens
// längdenhet, utom när skalan är enhetens omräkning (0,001 för millimeter):
// då står de i meter.
function isfKartMatris(ifc) {
  const T = _isf.varld.THREE;
  const k = ifc.karta, e = ifc.enhet || 1;
  const u = isfKartaIMeter(ifc) ? 1 : e;
  return new T.Matrix4().set(k.a, -k.o, 0, k.E * u, k.o, k.a, 0, k.N * u, 0, 0, 1, k.H * u, 0, 0, 0, 1);
}

function isfKartaIMeter(ifc) {
  const e = ifc.enhet || 1;
  return e !== 1 && Math.abs(ifc.karta.s - e) / e < 0.01;
}

// Lägger på varje modells färg ur förteckningen (eller tar bort den), bara där
// den har ändrats. Färgen och nedtoningen delar biblioteket i samma fält per
// element men slås ihop, så nedtoningen ligger kvar. Det markerade elementet
// markeras om efteråt, annars tar färgen över markeringen. Dolda modeller
// (listan Modeller) döljs här också.
async function isfFargaModeller(pid) {
  const v = _isf.varld;
  if (!v || _isf.projektId !== pid) return;
  for (const f of ilmFiler(pid)) {
    const info = _isf.laddade.get(f.ifc.itemId);
    const modell = v.fm.list.get(f.ifc.itemId);
    if (!info || !modell) continue;
    const farg = f.farg || null;
    if (info.farg === farg) continue;
    try {
      if (farg) await modell.setColor(undefined, new v.THREE.Color(farg));
      else await modell.resetColor(undefined);
      info.farg = farg;
    } catch (err) {
      console.warn('Modellvisaren: färg', f.ifc.namn, err);
    }
    // Krockens färger och markeringen ligger ovanpå modellens färg.
    const krock = _iskv.farger.get(f.ifc.itemId);
    if (krock) for (const [id, fg] of krock) await isfFargaElement(f.ifc.itemId, [id], fg);
    if (_isf.vald?.modelId === f.ifc.itemId) await isfMarkera(_isf.vald);
  }
  await iskvOmgivning();
  isfRitaVerktyg();   // listan Modeller visar färgerna
}

// Färgar element i en modell. Biblioteket slår ihop färgen med det som redan
// ligger på elementet, och en modellfärg vinner då. Därför töms elementet först.
async function isfFargaElement(modelId, ids, farg) {
  const v = _isf.varld;
  const m = v?.fm.list.get(modelId);
  if (!m || !ids.length) return;
  await m.resetHighlight(ids).catch(() => {});
  await m.highlight(ids, { color: new v.THREE.Color(farg), renderedFaces: v.FRAGS.RenderedFaces.TWO, opacity: 1, transparent: false }).catch(() => {});
}

// Tillbaka till krockens färg, annars modellens, annars elementets egen.
async function isfAterstallFarg(modelId, ids) {
  const v = _isf.varld;
  const m = v?.fm.list.get(modelId);
  if (!m || !ids.length) return;
  await m.resetHighlight(ids).catch(() => {});
  const farg = _isf.laddade.get(modelId)?.farg;
  const krock = _iskv.farger.get(modelId);
  const vanliga = ids.filter(id => !krock?.has(id));
  if (farg && vanliga.length) await m.setColor(vanliga, new v.THREE.Color(farg)).catch(() => {});
  for (const id of ids) if (krock?.has(id)) await isfFargaElement(modelId, [id], krock.get(id));
}

async function isfTomVisaren() {
  const v = _isf.varld;
  isfStangVerktyg();
  await isfRensaArende();
  _isf.vald = null;
  _isf.platser.clear();
  _isf.lage.clear();
  _isf.krockar.clear();
  _isf.doldaElement.clear();
  _isf.isolerade = null;
  _isf.visat = null;
  if (v) for (const id of [..._isf.laddade.keys()]) await v.fm.core.disposeModel(id).catch(() => {});
  _isf.laddade.clear();
  _isf.modellNr++;
  _isf.kartRam = null;
  _isf.laddFel = [];
}

// Alla laddade modellers utbredning, i visarens koordinater.
function isfModellernasLada() {
  const v = _isf.varld;
  const lada = new v.THREE.Box3();
  for (const m of v.fm.list.values()) {
    if (_isf.dolda.has(m.modelId)) continue;
    const b = m.box;
    if (b && !b.isEmpty()) lada.union(b);
  }
  return lada;
}

// Hela modellen snett ovanifrån.
async function isfVisaAllt() {
  const v = _isf.varld;
  if (!v) return;
  const lada = isfModellernasLada();
  if (lada.isEmpty()) return;
  const mitt = lada.getCenter(new v.THREE.Vector3());
  const r = Math.max(1, lada.getSize(new v.THREE.Vector3()).length());
  await v.world.camera.controls.setLookAt(mitt.x + r * 0.7, mitt.y + r * 0.55, mitt.z + r * 0.7, mitt.x, mitt.y, mitt.z, false);
  await v.world.camera.controls.fitToBox(lada, false, { paddingTop: 0.5, paddingBottom: 0.5, paddingLeft: 0.5, paddingRight: 0.5 });
  await isfUppdatera();
}

// Är någon modell laddad i visaren?
function isfHarModell() {
  return !!_isf.varld && _isf.varld.fm.list.size > 0;
}

// Text mitt i modellrutan, eller '' när modellen syns. Får innehålla HTML.
function isfMeddelande(projektId) {
  if (_isf.fel) return `<span class="text-red-700">${vkEsc(_isf.fel)}</span>`;
  if (!_isf.varld) return 'Startar modellvisaren…';
  if (ilmLaddar(projektId)) return 'Läser modellinställningarna…';
  if (!ilmFiler(projektId).length) {
    return `Projektet har ingen modell än.<br><span class="text-xs">Välj vilka IFC-filer den ska bestå av.</span>
      <div class="mt-3"><button onclick="ilmOppna('${vkEsc(projektId)}')"
        class="text-xs border rounded px-3 py-1.5 border-ads-blue bg-ads-blue text-white hover:bg-ads-blue-dark">Kom igång</button></div>`;
  }
  if (_isf.laddning && !isfHarModell()) {
    const l = _isf.laddning;
    return `Laddar modellen (${l.klara + 1} av ${l.totalt})…<br><span class="text-xs">${vkEsc(l.namn)}</span>`;
  }
  if (!isfHarModell() && _isf.laddFel.length) {
    return `<span class="text-red-700">Modellen gick inte att ladda.</span><br><span class="text-xs">${_isf.laddFel.map(vkEsc).join('<br>')}</span>
      <div class="mt-2 text-xs"><button onclick="ilmOppna('${vkEsc(projektId)}')" class="text-ads-blue hover:underline">Öppna modellinställningarna</button></div>`;
  }
  return '';
}

// Kort status i raden ovanför modellen.
function isfStatus() {
  if (_isf.laddning && isfHarModell()) return `Laddar ${_isf.laddning.klara + 1} av ${_isf.laddning.totalt}…`;
  if (_isf.laddFel.length && isfHarModell()) return `${_isf.laddFel.length} ${_isf.laddFel.length === 1 ? 'fil' : 'filer'} kunde inte laddas`;
  return '';
}

// ── Ärenden i modellen ────────────────────────────────────────────────────────
// Ett ärende placerat i Model Coordination har en nål (position), kamera
// (viewerState.viewport) och elementets id (externalId) i Autodesks koordinater:
//   IFC-modell:   externalId är elementets GlobalId. Position och kamera ligger
//                 i filens längdenhet med georeferensen (IfcMapConversion)
//                 pålagd, och viewerState.globalOffset ska läggas till (var 0
//                 i alla provade ärenden). isfFranAutodesk räknar tillbaka:
//                 ta bort kartan, till meter, Y uppåt, modellens förskjutning i
//                 visaren. Provat på R&D #19: nålen hamnar 0,000 m från sitt element.
//   Revit-modell: externalId är Revits UniqueId, som görs om till IFC-exportens
//                 GlobalId (isfRevitTillIfcGuid). Revits interna koordinater går
//                 inte att räkna om utan exportinställningarna, så nålen sätts
//                 mitt på elementet och märks som ungefärlig. Bara provat med
//                 påhittade id:n (R&D saknar Revit-modell med IFC-export).
// En omräknad nål kontrolleras mot sitt element (ISF_EXAKT_M); stämmer den
// inte används elementets mitt, så ett fel i kartan aldrig visar fel ställe.

const ISF_IFC_TECKEN = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

function isfArIfcGuid(s) {
  return /^[0-9A-Za-z_$]{22}$/.test(String(s || ''));
}

// 128 bitar (32 hextecken i vanlig ordning) → IFC:s komprimerade GlobalId (22 tecken).
function isfIfcGuidFranHex(hex) {
  const b = hex.match(/../g).map(h => parseInt(h, 16));
  const tal = [b[0], (b[1] << 16) | (b[2] << 8) | b[3], (b[4] << 16) | (b[5] << 8) | b[6],
               (b[7] << 16) | (b[8] << 8) | b[9], (b[10] << 16) | (b[11] << 8) | b[12], (b[13] << 16) | (b[14] << 8) | b[15]];
  const koda = (n, siffror) => { let s = ''; for (let i = 0; i < siffror; i++) { s = ISF_IFC_TECKEN[n % 64] + s; n = Math.floor(n / 64); } return s; };
  return koda(tal[0], 2) + tal.slice(1).map(n => koda(n, 4)).join('');
}

// Revits UniqueId (episod-GUID + "-" + element-id i hex) → GlobalId i IFC-exporten:
// episodens sista 8 hextecken XOR element-id (Revits ExportUtils.GetExportId).
// Gäller när exporten inte har fått egna GlobalId:n.
function isfRevitTillIfcGuid(uid) {
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([0-9a-f]{8})$/i.exec(String(uid || ''));
  if (!m) return null;
  const g = m[1].replace(/-/g, '');
  const sista = (parseInt(g.slice(24), 16) ^ parseInt(m[2], 16)) >>> 0;
  return isfIfcGuidFranHex(g.slice(0, 24) + sista.toString(16).padStart(8, '0'));
}

function isfArendetsGuid(lank) {
  const ext = lank?.details?.externalId;
  return isfArIfcGuid(ext) ? ext : isfRevitTillIfcGuid(ext);
}

function isfTre(p) {
  if (Array.isArray(p)) return [+p[0], +p[1], +p[2]];
  if (p && typeof p === 'object') return [+p.x, +p.y, +p.z];
  return null;
}

// En punkt i Autodesks koordinater för en IFC-fil → visarens koordinater:
//   Autodesk = georeferensen pålagd på IFC-filens egna koordinater (provat:
//     zonens hörn i Autodesks visare och i web-ifc stämmer på 0,2 mm)
//   .frag    = web-ifc:s koordinater (meter, Y uppåt) + getCoordinates()
//   visaren  = .frag + modellens förskjutning (autoCoordinate), matrixWorld
function isfFranAutodesk(p, offset, fil, modell, variant = ISF_KARTVARIANTER[0]) {
  const xyz = isfTre(p);
  if (!xyz || xyz.some(n => !Number.isFinite(n))) return null;
  const o = isfTre(offset) || [0, 0, 0];
  const e = fil.ifc.enhet || 1;
  let [x, y, z] = xyz.map((n, i) => (n + (Number.isFinite(o[i]) ? o[i] : 0)) * (variant.meter ? 1 / e : 1));
  const k = variant.utanKarta ? null : fil.ifc.karta;
  if (k) {
    const u = variant.kartaMeter ? 1 / e : 1, s = variant.kartaMeter ? 1 : k.s;
    const dx = x - k.E * u, dy = y - k.N * u;
    [x, y, z] = [(dx * k.a + dy * k.o) / s, (-dx * k.o + dy * k.a) / s, z - k.H * u];
  }
  const [kx, ky, kz] = _isf.laddade.get(modell.modelId)?.koord || [0, 0, 0];
  modell.object.updateMatrixWorld(true);
  return new _isf.varld.THREE.Vector3(x * e + kx, z * e + ky, -y * e + kz).applyMatrix4(modell.object.matrixWorld);
}

// Filer skriver georeferensen olika: kartans tal i filens längdenhet (som i
// R&D:s modeller) eller i meter, och nålen kan stå i filens enhet eller i meter.
// Rätt variant är den där nålen hamnar på sitt eget element (isfPlacera).
const ISF_KARTVARIANTER = [
  { kartaMeter: false, meter: false }, { kartaMeter: true, meter: false },
  { kartaMeter: false, meter: true },  { kartaMeter: true, meter: true },
];

// Var ärendet sitter i den lätta modellen, eller null om dess modell och element saknas.
async function isfPlacera(lank) {
  if (lank.bcf) return ibcfPlacera(lank.bcf);
  const v = _isf.varld;
  const T = v.THREE;
  const filer = ilmFiler(_isf.projektId).filter(f => v.fm.list.has(f.ifc.itemId));
  const lineage = isvLineage(lank.urn);
  const guid = isfArendetsGuid(lank);
  let fil = filer.find(f => f.ifc.itemId === lineage) || null;
  let localId = null;
  if (fil && guid) [localId] = await v.fm.list.get(fil.ifc.itemId).getLocalIdsByGuids([guid]);
  if (localId == null && guid) {
    for (const f of filer) {
      const [id] = await v.fm.list.get(f.ifc.itemId).getLocalIdsByGuids([guid]);
      if (id != null) { fil = f; localId = id; break; }
    }
  }
  if (!fil) return null;
  const m = v.fm.list.get(fil.ifc.itemId);
  let elementLada = null;
  if (localId != null) {
    // getMergedBox ger visarens koordinater (modellens förskjutning är med).
    const b = await m.getMergedBox([localId]);
    if (!b.isEmpty()) elementLada = b;
  }

  // Exakt: nålen på en IFC (samma fil, eller samma GlobalId som i en IFC) räknas om.
  let punkt = null, kamera = null, exakt = false, snitt = [];
  const ifcNal = fil.ifc.itemId === lineage || isfArIfcGuid(lank.details?.externalId);
  if (ifcNal && lank.details?.position) {
    const vs = lank.details.viewerState || {};
    // Den variant som lägger nålen närmast sitt element. Utan element att jämföra
    // med används standarden, om den hamnar vid modellen.
    const kontroll = elementLada || m.box.clone().expandByScalar(5);
    const [bast] = ISF_KARTVARIANTER.map(variant => ({ variant, p: isfFranAutodesk(lank.details.position, vs.globalOffset, fil, m, variant) }))
      .filter(x => x.p).map(x => ({ ...x, d: kontroll.distanceToPoint(x.p) })).sort((a, b) => a.d - b.d);
    if (bast && bast.d <= ISF_EXAKT_M) {
      const { p, variant } = bast;
      punkt = p;
      exakt = true;
      const oga = isfFranAutodesk(vs.viewport?.eye, vs.globalOffset, fil, m, variant);
      const mal = isfFranAutodesk(vs.viewport?.target, vs.globalOffset, fil, m, variant);
      if (oga && mal && oga.distanceTo(mal) > 1e-6) {
        kamera = { oga, mal, fov: Number(vs.viewport?.fieldOfView) || null, orto: !!vs.viewport?.isOrthographic };
      }
      snitt = isfSparadeSnitt(vs, fil, m, p, variant);
    }
  }
  if (!punkt && elementLada) punkt = elementLada.getCenter(new T.Vector3());
  if (!punkt) return null;
  return { modelId: fil.ifc.itemId, localId, punkt, elementLada, kamera, exakt, snitt };
}

// Snitten som sparades med ärendet i ACC (viewerState.cutplanes, [a, b, c, d]
// per plan i Autodesks koordinater), omräknade till visarens. Autodesk skär
// bort sidan där a·x + b·y + c·z + d > 0, så normalen vänds: three.js behåller
// sidan normalen pekar mot. Skulle ett omräknat snitt skära bort ärendets egen
// punkt är något fel (okänt format eller tecken), och då används inget av dem;
// vyn faller tillbaka på lådan runt ärendet. Inte provat mot ett riktigt ärende
// med sparat snitt (2026-11-10).
function isfSparadeSnitt(vs, fil, m, punkt, variant) {
  const ut = [];
  for (const cp of Array.isArray(vs.cutplanes) ? vs.cutplanes : []) {
    const t = Array.isArray(cp) ? cp.map(Number) : cp && typeof cp === 'object' ? [+cp.x, +cp.y, +cp.z, +cp.w] : null;
    if (!t || t.length < 4 || t.some(n => !Number.isFinite(n))) return [];
    const [a, b, c, d] = t;
    const l2 = a * a + b * b + c * c;
    if (l2 < 1e-12) continue;
    const l = Math.sqrt(l2);
    const p0 = [-a * d / l2, -b * d / l2, -c * d / l2];
    const pa = isfFranAutodesk(p0, vs.globalOffset, fil, m, variant);
    const pb = isfFranAutodesk([p0[0] + a / l, p0[1] + b / l, p0[2] + c / l], vs.globalOffset, fil, m, variant);
    if (!pa || !pb || pa.distanceTo(pb) < 1e-9) return [];
    const normal = pa.clone().sub(pb).normalize();
    if (normal.dot(punkt.clone().sub(pa)) < -ISF_SNITT_SLACK_M) return [];
    ut.push({ normal, punkt: pa });
  }
  return ut;
}

// Finns varje placerat ärende i projektets lätta modell? En sökning per modell
// för alla ärendens GlobalId:n på en gång. Styr gråmarkeringen i listan.
async function isfKartlagg(pid) {
  const v = _isf.varld;
  if (!v || _isf.projektId !== pid) return;
  await _isv.placeringar.get(pid)?.catch(() => {});
  if (_isf.varld !== v) return;
  const filer = ilmFiler(pid).filter(f => v.fm.list.has(f.ifc.itemId));
  const lineages = new Set(filer.map(f => f.ifc.itemId));
  const arenden = isAllaArenden().filter(a => a.projektId === pid && _isv.arenden.get(a.id)).map(a => [a.id, _isv.arenden.get(a.id)]);
  const guid = new Map(arenden.map(([id, l]) => [id, isfArendetsGuid(l)]).filter(([, g]) => g));
  const lista = [...new Set(guid.values())];
  const hittade = new Set();
  if (lista.length) {
    for (const m of filer.map(f => v.fm.list.get(f.ifc.itemId))) {
      const ids = await m.getLocalIdsByGuids(lista).catch(() => []);
      lista.forEach((g, i) => { if (ids[i] != null) hittade.add(g); });
    }
  }
  if (_isf.varld !== v || _isf.projektId !== pid) return;
  _isf.lage = new Map(arenden.map(([id, l]) => [id, lineages.has(isvLineage(l.urn)) || hittade.has(guid.get(id)) ? 'ja' : 'nej']));
  isvRitaRad();
  await ibcfKartlagg(pid);
  // Ärenden med en clashgrupp kan visas ändå: det andra elementet, eller samma
  // element med ett annat id, kan finnas här. De provas när de klickas. Grupperna
  // hämtas inte bara för detta: är de inte redan lästa blir raden grå men klickbar.
  const grupper = await _iskr.grupper.get(pid)?.catch(() => null);
  if (!grupper || _isf.projektId !== pid) return;
  for (const [id, l] of _isf.lage) if (l === 'nej' && grupper.has(id)) _isf.lage.set(id, 'kanske');
  isvRitaRad();
}

// 'ja', 'nej', 'kanske' (provas vid klick), 'borta' (BCF: elementen saknas men
// platsen är känd) eller null (okänt än, eller ett annat projekt än det som visas).
function isfArendeLage(id) {
  return _isf.lage.get(id) || null;
}

// Tar bort förra ärendets markör, färger och krock. Snittet ersätts av nästa.
async function isfRensaArende() {
  const v = _isf.varld;
  if (!v) return;
  if (_isf.markor) { _isf.markor.removeFromParent(); _isf.markor.material.map?.dispose(); _isf.markor.material.dispose(); _isf.markor = null; }
  await iskvRensa();
}

let _isfArendeNr = 0;

// Går till ärendet. Kameran rör sig direkt vid klicket om nålen går att placera
// (Mahdi, 2026-11-10); elementen som krockar slås upp under tiden, färgas när de
// är kända, och markören flyttas till den exakta punkten där de möts.
//   tidigt   ärendets egna modeller är inne men resten laddas fortfarande
//   stilla   ärendet visas redan: räkna om krocken men rör inte kamera och snitt
// Stängs visaren mitt i sökningen finns inget kvar att visa, och felet är inget fel.
async function isfGaTillArende(...val) {
  const v = _isf.varld;
  try { await isfGaTill(...val); } catch (err) { if (_isf.varld === v && v) console.warn('Modellvisaren: gå till ärende', err); }
}

async function isfGaTill(arende, lank, tidigt = false, stilla = false) {
  const nr = ++_isfArendeNr;
  const inaktuell = () => nr !== _isfArendeNr || _isf.varld !== v;
  if (!arende) return;
  const v = _isf.varld;
  if (_isf.projektId !== arende.projektId) return;
  // Visaren startar fortfarande: ärendets modeller hämtas först och vyn går hit.
  if (!v) {
    if (_isf.startar) { _isf.vantar = true; _iskv.laddar = true; iskvRitaKort(); isfArendetsKrockfiler(arende, lank); }
    return;
  }
  // Laddas modellen fortfarande går isfLaddaProjekt hit när ärendets filer är inne.
  if (!tidigt && (_isf.laddar || ilmLaddar(arende.projektId))) {
    _isf.vantar = true;
    isfArendetsKrockfiler(arende, lank);
    if (!isfArendetsModellerInne()) {
      // Det förra ärendets krock ska inte stå kvar under väntan.
      await isfRensaArende();
      if (!inaktuell()) { _iskv.laddar = true; iskvRitaKort(); }
      return;
    }
    _isf.vantar = false;
  }
  if (!isfHarModell()) return;

  let plats = _isf.platser.get(arende.id);
  if (plats === undefined) {
    if (lank) try { plats = await isfPlacera(lank); } catch (err) { if (_isf.varld === v) console.warn('Modellvisaren: placera', err); }
    if (lank) _isf.platser.set(arende.id, plats || null);
  }
  if (inaktuell()) return;
  if (!stilla) {
    _isf.isolerade = null;
    _isf.doldaElement.clear();
    _isf.snittRort = false;   // ett snitt från det förra ärendet gäller inte här
    if (_iss.fran) iskoSnittFranYta(false);
  }
  if (plats && !stilla) {
    isfFlygTill(plats.punkt, plats.kamera);
    if (plats.baraVy) issRensa(); else isfArendesnitt(plats.punkt, plats.snitt);
  }
  await isfRensaArende();
  if (inaktuell()) return;
  _isf.markorSkala = ISF_MARKOR;
  if (plats) { _isf.visat = arende.id; if (!plats.baraVy) isfSattMarkor(arende, plats.punkt); }
  await isfMarkera(null);
  if (inaktuell()) return;

  _iskv.laddar = true;
  iskvRitaKort();
  if (!plats) isvSattStatus('Letar upp ärendets element…'); else isvRitaRad();
  const lofte = _isf.krockar.get(arende.id) || iskrKrockar(arende, lank, plats);
  if (lank) _isf.krockar.set(arende.id, lofte);
  const krock = await lofte;
  // Ett fel hos Autodesk sparas inte: nästa klick frågar igen (se ISKR_VILA_MS).
  if (krock.fel && _isf.krockar.get(arende.id) === lofte) _isf.krockar.delete(arende.id);
  if (inaktuell()) return;
  const k = await iskvVisa(krock).catch(err => { if (_isf.varld === v) console.warn('Modellvisaren: krock', err); return null; });
  if (inaktuell()) return;
  await iskvOmgivning();
  if (inaktuell()) return;

  if (!k) {
    isvSattStatus(plats?.baraVy ? 'Bara platsen visas, med ärendets kamera.' : plats ? (plats.exakt ? '' : 'Ungefärlig placering: markören visas mitt på elementet.')
      : krock.formlost || krock.osaker ? '' : lank?.bcf ? (lank.bcf.delar.length ? 'Ärendets element finns inte i den lätta modellen.' : 'BCF-filen anger inget element, och platsen gick inte att räkna ut.') : lank ? 'Ärendets modell finns inte i den lätta modellen.' : 'Ärendet är inte placerat i någon modell.');
    if (!plats) { _isf.lage.set(arende.id, 'nej'); isvRitaRad(); }
    return;
  }
  _isf.lage.set(arende.id, 'ja');
  _isf.visat = arende.id;
  // Nålen är exakt: behåll den, och ärendets egen kamera, om den sitter vid
  // krocken. Annars är krockens skärningspunkt den säkra platsen.
  // Linjen visar platsen; en liten markör skymmer den inte.
  if (k.linjer?.length) _isf.markorSkala = ISF_MARKOR_LITEN;
  const vidNalen = plats?.exakt && k.lada.distanceToPoint(plats.punkt) <= ISF_EXAKT_M;
  isfSattMarkor(arende, vidNalen ? plats.punkt : k.mitt);
  // Visas ärendet redan (stilla) flyttas vyn bara om krocken visade sig ligga
  // någon annanstans, och bara om användaren inte själv har tagit över.
  const fel = !_isf.flogTill || _isf.flogTill.distanceTo(k.mitt) > 0.25;
  if (!_isf.snittRort && !plats?.exakt && !plats?.vyOk && (!stilla || (fel && !_isf.kameraRort))) isfTillKrock(k);
  const [par] = krock.par;
  isvSattStatus(krock.kalla === 'mc' && !(par.a && par.b) && !par.formlost ? 'Bara det ena av elementen finns i den lätta modellen.' : '');
}

// Kamera, snitt och markör till krocken.
function isfTillKrock(k, flyttaMarkor = false) {
  // En liten krock (ett rör) visas närmare än en stor. Finns bara det ena
  // elementet är krockens storlek okänd.
  const storlek = k.typ === 'halv' ? Infinity : k.lada.getSize(new _isf.varld.THREE.Vector3()).length();
  isfFlygTill(k.mitt, null, Math.min(ISF_NARA_M, Math.max(1.5, storlek * 5)));
  isfArendesnitt(k.mitt, null);
  if (flyttaMarkor && _isf.markor) _isf.markor.position.copy(k.mitt);
  _isf.varld.rita();
}

// Vilka IFC-filer ärendets krock ligger i, så att de laddas före de andra.
function isfArendetsKrockfiler(arende, lank) {
  _isf.arendetsFiler = null;
  _isf.tidigt = isfNyttTidigt(arende.id);
  iskrPar(arende.projektId, arende.id, lank?.details?.externalId).then(({ par }) => {
    if (_isv.aktiv?.id !== arende.id || _isf.projektId !== arende.projektId) return;
    // En Revit-fil: IFC-filen som den hittades i förra gången (iskrMinnsFil).
    const kanda = isvLasVal(`isf-revit-ifc:${arende.projektId}`, {});
    const urFiler = [...new Set(par.flatMap(p => [p.v.lineage, p.h.lineage]).filter(Boolean))];
    _isf.arendetsFiler = new Set(urFiler.flatMap(l => [l, ...(kanda[l] || [])]));
    if (lank?.bcf) for (const f of ilmFiler(arende.projektId)) if (lank.bcf.filer.includes(isfStam(f.ifc.namn))) _isf.arendetsFiler.add(f.ifc.itemId);
    if (_isf.tidigt.arende === arende.id) _isf.tidigt.par = par;
    isfForsokTidigt(arende.projektId);
    // Första gången: IFC-filen med samma namn som Revit-filen är en bra gissning.
    const ifc = ilmFiler(arende.projektId);
    for (const l of urFiler) {
      if (kanda[l] || !_isf.laddar || ifc.some(f => f.ifc.itemId === l)) continue;
      isfFilstam(arende.projektId, l).then(stam => {
        if (!stam || _isv.aktiv?.id !== arende.id || !_isf.arendetsFiler) return;
        for (const f of ifc) if (isfStam(f.ifc.namn) === stam) _isf.arendetsFiler.add(f.ifc.itemId);
      });
    }
  }).catch(() => {});
}

function isfStam(namn) {
  // Utan sökväg och filändelse, och utan det som står efter ändelsen (" (v12)").
  const fil = String(namn || '').split(/[\\/]/).pop().trim();
  return fil.replace(/\.(rvt|ifc|ifczip|ifcxml|nwc|nwd|dwg|frag)(?![a-z0-9]).*$/i, '').replace(/\.[a-z0-9]{2,4}$/i, '').trim().toLowerCase();
}

const _isfStammar = new Map();   // fil → löfte om filnamnet utan ändelse, eller ''

function isfFilstam(pid, lineage) {
  if (!_isfStammar.has(lineage)) {
    _isfStammar.set(lineage, getItemTip(pid, lineage).then(t => isfStam(t?.attributes?.displayName || t?.attributes?.name), () => ''));
  }
  return _isfStammar.get(lineage);
}

// Är nålens modell (och krockens, när de är kända) redan laddade?
function isfArendetsModellerInne() {
  const filer = ilmFiler(_isf.projektId).filter(isfArendetsFil);
  return filer.length > 0 && filer.every(f => _isf.laddade.has(f.ifc.itemId));
}

// Kameran vid ett ärende:
//   - Planen (knappen Plan): rakt uppifrån, norr uppåt.
//   - Ärendets sparade kamera: samma plats och riktning som i Model Coordination,
//     med dess bildvinkel. Mittpunkten för snurrandet läggs på ärendets djup längs
//     blicken, vilket inte ändrar bilden.
//   - Annars (till exempel nål på en Revit-modell): snett uppifrån, så nära
//     att krocken syns tydligt (ISF_NARA_M).
function isfFlygTill(punkt, kamera, nara = ISF_NARA_M) {
  const v = _isf.varld;
  const T = v.THREE;
  const kam = v.world.camera.three;
  _isf.flogTill = punkt.clone();
  _isf.kameraRort = false;
  if (v.fovStandard == null) v.fovStandard = kam.fov || 60;
  const sparad = !_isf.arendePlan && kamera && !kamera.orto ? kamera : null;
  const fovGrader = sparad?.fov >= 10 && sparad.fov <= 120 ? sparad.fov : v.fovStandard;
  if (kam.isPerspectiveCamera && kam.fov !== fovGrader) { kam.fov = fovGrader; kam.updateProjectionMatrix(); }
  const fov = fovGrader * Math.PI / 180;
  let oga, mal;
  if (_isf.arendePlan) {
    mal = punkt.clone();
    oga = punkt.clone().add(new T.Vector3(0, 1, 0.0001).normalize().multiplyScalar(ISF_PLAN_RADIE_M / Math.tan(fov / 2)));
  } else if (sparad) {
    const riktning = sparad.mal.clone().sub(sparad.oga).normalize();
    const djup = punkt.clone().sub(sparad.oga).dot(riktning);
    oga = sparad.oga.clone();
    mal = oga.clone().add(riktning.multiplyScalar(djup > 0.5 ? djup : sparad.oga.distanceTo(sparad.mal)));
  } else {
    const riktning = kamera ? kamera.mal.clone().sub(kamera.oga).normalize() : new T.Vector3(-1, -0.8, -1).normalize();
    mal = punkt.clone();
    oga = punkt.clone().sub(riktning.multiplyScalar(nara / Math.sin(fov / 2)));
  }
  v.world.camera.controls.setLookAt(oga.x, oga.y, oga.z, mal.x, mal.y, mal.z, true);
}

// Snittet ett ärende öppnas med. Det går att dra i direkt (issues-snitt.js).
//   - Planen: ett vågrätt plan strax över ärendet.
//   - Sparade snitt i ACC: precis de.
//   - Annars en låda runt rummet, ISF_RUM_M åt varje håll.
function isfArendesnitt(punkt, sparade) {
  const T = _isf.varld.THREE;
  const upp = new T.Vector3(0, 1, 0);
  _isf.snittArende = _isf.arendePlan
    ? { plan: [{ normal: upp.clone().negate(), punkt: punkt.clone().addScaledVector(upp, ISF_PLAN_OVER_M) }] }
    : sparade?.length ? { plan: sparade.map(s => ({ normal: s.normal.clone(), punkt: s.punkt.clone() })) }
    : { lada: new T.Box3(punkt.clone(), punkt.clone()).expandByScalar(ISF_RUM_M) };
  isfAterstallSnitt();
}

function isfAterstallSnitt() {
  const s = _isf.snittArende;
  if (!s) return;
  if (s.lada) issSattLada(s.lada.clone()); else issSattPlan(s.plan);
  _isf.snittRort = false;
  isfRitaVerktyg();
}

// Markören: en cirkel med vit kant i ärendets statusfärg från ACC, lika stor på
// skärmen oavsett avstånd och synlig genom det som ligger framför.
function isfSattMarkor(arende, punkt) {
  const v = _isf.varld;
  if (!_isf.markor) {
    _isf.markor = isfMarkorSprite(v.THREE, IS_STATUS[arende.status]?.farg || '#E8590C');
    v.over.add(_isf.markor);
  }
  _isf.markor.position.copy(punkt);
  _isf.markor.scale.set(_isf.markorSkala, _isf.markorSkala, 1);
  v.rita();
}

// Knappen Plan: växlar mellan planen uppifrån och ärendets egen vy.
function isfVaxlaPlan() {
  _isf.arendePlan = !_isf.arendePlan;
  isvRitaRad();
  if (_isv.aktiv) isfGaTillArende(_isv.aktiv, _isv.lank);
}

// Knappen Ärendets vy: tillbaka till ärendets egen vy, också från planen.
function isfTillArendetsVy() {
  _isf.arendePlan = false;
  isvRitaRad();
  if (_isv.aktiv) isfGaTillArende(_isv.aktiv, _isv.lank);
}

// Markören: en rund bild (canvas) med statusfärgen och vit kant, som alltid
// vänder sig mot kameran och har samma storlek på skärmen.
function isfMarkorSprite(T, farg) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.shadowColor = 'rgba(0,0,0,0.45)';
  g.shadowBlur = 10;
  g.beginPath();
  g.arc(64, 64, 46, 0, Math.PI * 2);
  g.fillStyle = '#FFFFFF';
  g.fill();
  g.shadowBlur = 0;
  g.beginPath();
  g.arc(64, 64, 36, 0, Math.PI * 2);
  g.fillStyle = farg;
  g.fill();
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(new T.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  sprite.renderOrder = 999;
  return sprite;
}

// Visas det valda ärendet i modellen (för knapparna i raden)?
function isfArendeVisas() {
  const id = _isv.aktiv?.id;
  return !!id && _isf.visat === id;
}

// ── Mus: som i Model Coordination ────────────────────────────────────────────
// Mahdi (2026-11-06): kontrollerna ska kännas som Autodesks visare i Model
// Coordination, och snurra i lugnare takt än That Opens standard:
//   vänster drag   snurra runt mittpunkten
//   höger drag     panorera (även mittenknappen)
//   hjul           zooma mot muspekaren, och vidare förbi punkten
//   klick          välj element
//   dubbelklick    zooma in på elementet; det blir ny mittpunkt
// Rörelserna följer musen direkt (ingen eftersläpning), men byte av vy glider.

const ISF_SNURR_FART = 0.5;   // That Opens standard är 1, vilket upplevdes som för snabbt
const ISF_ZOOM_FART  = 0.6;

function isfStallInMusen(c) {
  const A = c.constructor.ACTION;
  c.mouseButtons.left   = A.ROTATE;
  c.mouseButtons.right  = A.TRUCK;
  c.mouseButtons.middle = A.TRUCK;
  c.mouseButtons.wheel  = A.DOLLY;
  c.touches.one   = A.TOUCH_ROTATE;
  c.touches.two   = A.TOUCH_DOLLY_TRUCK;
  c.touches.three = A.TOUCH_TRUCK;
  c.azimuthRotateSpeed = ISF_SNURR_FART;
  c.polarRotateSpeed   = ISF_SNURR_FART;
  c.dollySpeed         = ISF_ZOOM_FART;
  c.truckSpeed         = 2;          // panorering följer pekaren
  c.dollyToCursor      = true;
  c.infinityDolly      = true;       // zooma vidare in i modellen i stället för att fastna
  c.minDistance        = 0.5;
  c.maxDistance        = 1e5;        // That Opens orbitläge sätter 300 m, för lite för stora projekt
  c.draggingSmoothTime = 0;
  c.smoothTime         = 0.2;
}

// Kameran till en låda, i nuvarande blickriktning, så att den fyller ungefär
// halva bilden.
async function isfZoomaTillLada(lada) {
  const v = _isf.varld;
  if (!v || !lada || lada.isEmpty()) return;
  const T = v.THREE;
  const c = v.world.camera.controls;
  const mitt = lada.getCenter(new T.Vector3());
  const radie = Math.max(0.3, lada.getBoundingSphere(new T.Sphere()).radius);
  const fov = (v.world.camera.three.fov || 45) * Math.PI / 180;
  const riktning = c.getPosition(new T.Vector3()).sub(c.getTarget(new T.Vector3())).normalize();
  const oga = mitt.clone().add(riktning.multiplyScalar(radie / Math.sin(fov / 2) * 1.6));
  await c.setLookAt(oga.x, oga.y, oga.z, mitt.x, mitt.y, mitt.z, true);
}

function isfElementLada(e) {
  return _isf.varld.fm.list.get(e.modelId)?.getMergedBox([e.localId]).catch(() => null);
}

// Knappen Hem: ärendets vy, eller hela modellen när inget ärende är valt.
function isfHem() {
  if (isfArendeVisas()) isfTillArendetsVy(); else isfVisaAllt();
}

// Knappen Passa in: det markerade elementet, annars allt som syns.
async function isfPassa() {
  if (_isf.vald) return isfZoomaTillLada(await isfElementLada(_isf.vald));
  return isfVisaAllt();
}

function isfVridpunkt(p) {
  _isf.varld.world.camera.controls.setOrbitPoint(p.x, p.y, p.z);
}

// Dubbelklick utan verktyg: zooma in på elementet under musen och snurra runt det.
async function isfZoomaTillElement() {
  const traff = await isfTraff();
  if (traff) isfZoomaTillLada(await isfElementLada(traff));
}

// ── Dölja och isolera ─────────────────────────────────────────────────────────

function isfDoljValt() {
  const e = _isf.vald;
  if (!e) return;
  if (!_isf.doldaElement.has(e.modelId)) _isf.doldaElement.set(e.modelId, new Set());
  _isf.doldaElement.get(e.modelId).add(e.localId);
  _isf.isolerade?.get(e.modelId)?.delete(e.localId);
  _isf.isolerNr++;
  isfMarkera(null);
  iskvOmgivning();
  isfRitaVerktyg();
}

function isfIsolera() {
  const e = _isf.vald;
  if (!e) return;
  _isf.isolerade = new Map([[e.modelId, new Set([e.localId])]]);
  _isf.isolerNr++;
  iskvOmgivning();
  isfRitaVerktyg();
}

function isfVisaAlltDolt() {
  _isf.isolerade = null;
  _isf.doldaElement.clear();
  if (_isf.dolda.size) isfVisaAllaModeller(); else iskvOmgivning();
  isfRitaVerktyg();
}

// ── Mus: välja element, mäta, snitt på en yta ─────────────────────────────────

// Det närmaste synliga elementet under musen: { modelId, localId, punkt, normal }.
// Det som snittet har skurit bort, och det som är nedtonat framför krocken,
// träffas inte förrän det som ligger bakom har missats.
async function isfTraff() {
  const v = _isf.varld;
  if (!v || !isfHarModell()) return null;
  const mus = v.components.get(v.OBC.Raycasters).get(v.world).mouse.rawPosition;
  const data = { camera: v.world.camera.three, dom: v.world.renderer.three.domElement, mouse: mus };
  const klipp = v.world.renderer.clippingPlanes;
  const alla = (await Promise.all([...v.fm.list.values()].map(async m =>
    ((await m.raycastAll(data).catch(() => null)) || []).map(t => ({ modelId: m.modelId, localId: t.localId, punkt: t.point, normal: t.normal, d: t.distance }))))).flat()
    .filter(t => t.localId != null && klipp.every(p => p.distanceToPoint(t.punkt) >= -1e-3))
    .sort((a, b) => a.d - b.d);
  if (_isf.omgivning === 'tona' && _iskv.farger.size) {
    const krock = alla.find(t => _iskv.farger.get(t.modelId)?.has(t.localId));
    if (krock) return krock;
  }
  return alla[0] || null;
}

function isfKopplaMus(behallare) {
  let ned = null;
  behallare.addEventListener('pointerdown', e => {
    ned = { x: e.clientX, y: e.clientY };
    if (_isko.meny) iskoMeny(_isko.meny);   // ett klick i modellen stänger menyn
  });
  behallare.addEventListener('pointerup', async e => {
    if (!ned) return;
    const flytt = Math.hypot(e.clientX - ned.x, e.clientY - ned.y);
    ned = null;
    if (flytt > 4 || _isf.mat) return;
    // Höger drag panorerar; ett klick utan rörelse öppnar menyn.
    if (e.button === 2) return iskoHogerklick(e);
    if (e.button !== 0) return;
    const traff = await isfTraff();
    if (_iss.fran) {
      if (!traff?.normal) return;
      iskoSnittFranYta(false);
      return isfSnittYta(traff);
    }
    await isfMarkera(traff && { modelId: traff.modelId, localId: traff.localId });
  });
  // Delete tar bort mätningen under musen (som i That Opens exempel).
  let over = false;
  behallare.addEventListener('pointerenter', () => { over = true; });
  behallare.addEventListener('pointerleave', () => { over = false; });
  document.addEventListener('keydown', async e => {
    if (!over || !_isf.mat || !_isf.varld || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
    if (e.target.closest?.('input, select, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
    const OBF = await isfFront();
    _isf.varld?.components.get(OBF.LengthMeasurement).delete();
  });
  behallare.addEventListener('dblclick', async () => {
    const v = _isf.varld;
    if (!v) return;
    if (_isf.mat) {
      const OBF = await isfFront();
      v.components.get(OBF.LengthMeasurement).create();
    } else await isfZoomaTillElement();
  });
  // Webbläsarens egen meny ska inte komma upp.
  behallare.addEventListener('contextmenu', e => e.preventDefault());
}

async function isfMarkera(ny) {
  const v = _isf.varld;
  if (!v) return;
  const forra = _isf.vald;
  _isf.vald = ny;
  if (forra) await isfAterstallFarg(forra.modelId, [forra.localId]);
  if (ny) await isfFargaElement(ny.modelId, [ny.localId], isfValdFarg(ny.modelId));
  isfUppdatera();
  isfRitaVerktyg();
  isfRitaEgenskaper();
}

// ── Listan Modeller ───────────────────────────────────────────────────────────

// Förbättring 2: listan Modeller, med färg, namn och IFC-datum (gult när det är
// äldre än ILM_GAMMAL_DAGAR), och en kryssruta som visar eller döljer modellen.
// Vad som är dolt gäller bara den egna webbläsaren.
function isfModellMenyHtml() {
  const pid = _isf.projektId;
  const filer = ilmFiler(pid).filter(f => _isf.laddade.has(f.ifc.itemId));
  const rader = filer.map((f, i) => {
    const dold = _isf.dolda.has(f.ifc.itemId);
    const datum = ilmIfcDatum(pid, f);
    const gammal = ilmArGammal(datum);
    const ny = ilmArInaktuell(pid, f);
    return `
      <label class="flex items-center gap-2 px-3 py-1 hover:bg-ads-gray cursor-pointer ${dold ? 'text-ads-muted' : 'text-ads-text'}">
        <input type="checkbox" ${dold ? '' : 'checked'} onchange="isfVaxlaModell(${i})" class="accent-ads-blue" />
        <span class="shrink-0 w-3 h-3 rounded-full border border-ads-border" style="${ilmFargRuta(f.farg || null)}"></span>
        <span class="truncate flex-1" title="${vkEsc(f.ifc.sokvag ? `${f.ifc.sokvag} / ${f.ifc.namn}` : f.ifc.namn)}">${vkEsc(f.ifc.namn)}</span>
        ${ny ? '<span class="shrink-0 w-2 h-2 rounded-full bg-red-600" title="Det finns en nyare version av IFC-filen"></span>' : ''}
        <span class="shrink-0 text-[10px] ${gammal ? 'text-amber-800 bg-amber-100 rounded px-1' : 'text-ads-muted'}"
              title="När IFC-versionen i modellen laddades upp till ACC">${ilmDatum(datum) || ''}</span>
      </label>`;
  }).join('');
  const nya = ilmFiler(pid).filter(f => ilmArInaktuell(pid, f) && !ilmUpptagen(pid, f.ifc.itemId)).length;
  return `
    <div class="absolute bottom-full left-24 mb-2 w-80 bg-white border border-ads-border rounded shadow-lg text-xs">
      <div class="px-3 pt-2 pb-1.5 flex items-center gap-2 text-[11px] text-ads-muted border-b border-ads-border/60">
        <span class="font-semibold uppercase tracking-wider">Modeller</span><span class="flex-1"></span>
        ${_isf.dolda.size ? '<button onclick="isfVisaAllaModeller()" class="text-ads-blue hover:underline">Visa alla</button>' : ''}
      </div>
      ${nya ? `
        <div class="px-3 py-1.5 flex items-center gap-2 bg-red-50 text-red-700 border-b border-ads-border/60">
          <span class="flex-1">${nya} ${nya === 1 ? 'IFC-fil har' : 'IFC-filer har'} en ny version.</span>
          <button onclick="ilmUppdateraAlla('${vkEsc(pid)}')" class="font-medium hover:underline">Uppdatera</button>
        </div>` : ''}
      <div class="max-h-64 overflow-y-auto py-1">${rader || '<div class="px-3 py-2 text-ads-muted">Inga modeller laddade.</div>'}</div>
      <button onclick="iskoMeny('modeller'); ilmOppna('${vkEsc(pid)}')" title="Välj vilka IFC-filer som ingår, deras färger och var modellen sparas"
              class="w-full text-left px-3 py-2 border-t border-ads-border/60 text-ads-blue hover:bg-ads-gray rounded-b">⚙ Modellinställningar…</button>
    </div>`;
}

function isfVaxlaModell(i) {
  const f = ilmFiler(_isf.projektId).filter(x => _isf.laddade.has(x.ifc.itemId))[i];
  if (!f) return;
  if (_isf.dolda.has(f.ifc.itemId)) _isf.dolda.delete(f.ifc.itemId); else _isf.dolda.add(f.ifc.itemId);
  isfSparaDolda();
}

function isfVisaAllaModeller() {
  _isf.dolda.clear();
  isfSparaDolda();
}

async function isfSparaDolda() {
  isvSparaVal(`isf-dolda:${_isf.projektId}`, [..._isf.dolda]);
  isfRitaVerktyg();
  iskvRitaKort();
  await isfFargaModeller(_isf.projektId);
}

// Lägger ett snitt. 'lada' läggs runt det markerade elementet, krocken eller det
// man ser; 'x', 'y' och 'z' är plan genom vyns mittpunkt (Y är uppåt i visaren).
async function isfSnitt(slag) {
  const v = _isf.varld;
  if (!v) return;
  const T = v.THREE;
  const mal = v.world.camera.controls.getTarget(new T.Vector3());
  const hel = isfModellernasLada();
  if (slag === 'lada') {
    const krock = _iskv.krock?.par[_iskv.nr]?.skarning;
    let lada = _isf.vald ? (await isfElementLada(_isf.vald))?.clone().expandByScalar(0.5) : krock ? krock.lada.clone().expandByScalar(1.5) : null;
    if (!lada) {
      const d = v.world.camera.controls.getPosition(new T.Vector3()).distanceTo(mal) * 0.4;
      lada = new T.Box3(mal.clone(), mal.clone()).expandByScalar(d).intersect(hel.clone().expandByScalar(0.05));
      if (lada.isEmpty()) lada = hel.clone().expandByScalar(0.05);
    }
    issSattLada(lada);
  } else {
    const punkt = _iskv.krock?.par[_iskv.nr]?.skarning?.mitt.clone() || hel.clampPoint(mal, new T.Vector3());
    // Planet skär bort sidan mot kameran, så att snittytan syns.
    const n = slag === 'x' ? new T.Vector3(1, 0, 0) : slag === 'y' ? new T.Vector3(0, 1, 0) : new T.Vector3(0, 0, 1);
    if (slag === 'y') punkt.y += _iskv.krock ? 0.5 : 0;
    if (n.dot(v.world.camera.controls.getPosition(new T.Vector3()).sub(punkt)) > 0) n.negate();
    issLaggTillPlan(punkt, n);
  }
  _isf.snittRort = true;
  issVisaHandtag(true);
  isfRitaVerktyg();
}

// Ett plan på ytan man klickat på, en centimeter in så att ytan själv försvinner.
function isfSnittYta(traff) {
  const n = traff.normal.clone().normalize().negate();
  issLaggTillPlan(traff.punkt.clone().addScaledVector(n, 0.01), n);
  _isf.snittRort = true;
  isfRitaVerktyg();
}

function isfTaBortSnitt() {
  _isf.snittRort = true;
  issRensa();
}

async function isfMat() {
  const v = _isf.varld;
  if (!v) return;
  try {
    const OBF = await isfFront();
    await isfEtiketter(v);
    const m = v.components.get(OBF.LengthMeasurement);
    if (!m.world) {
      m.world = v.world;
      m.color = new v.THREE.Color('#E8590C');
      m.units = 'mm';
      m.rounding = 0;
      m.snapDistance = 0.3;
    }
    _isf.mat = !_isf.mat;
    m.enabled = _isf.mat;
    if (_isf.mat) await isfMarkera(null);
  } catch (err) {
    console.warn('Modellvisaren: mätning', err);
    _isf.mat = false;
    isvSattStatus('Mätverktyget gick inte att starta.', true);
  }
  isfRitaVerktyg();
}

// Mätningarnas siffror är HTML-etiketter (CSS2D), som den vanliga renderaren
// inte ritar. Ett eget etikettlager läggs ovanpå modellen första gången.
async function isfEtiketter(v) {
  if (v.etiketter) return;
  const { CSS2DRenderer } = await import('three/examples/jsm/renderers/CSS2DRenderer.js');
  const r = new CSS2DRenderer();
  Object.assign(r.domElement.style, { position: 'absolute', top: '0', left: '0', pointerEvents: 'none' });
  v.behallare.appendChild(r.domElement);
  const storlek = () => r.setSize(v.behallare.clientWidth, v.behallare.clientHeight);
  storlek();
  v.world.renderer.onAfterUpdate.add(() => r.render(v.world.scene.three, v.world.camera.three));
  v.etiketter = { r, storlek };
}

async function isfRensaMatningar() {
  const v = _isf.varld;
  if (!v || !_isf.front) return;
  const OBF = await isfFront();
  v.components.get(OBF.LengthMeasurement).list.clear();
}

// Stänger mätning och snitt (vid projektbyte och när panelen stängs).
function isfStangVerktyg() {
  const v = _isf.varld;
  _isko.meny = null;
  _isf.snittArende = null;
  _isf.snittRort = false;
  if (v) issRensa();
  if (v && _isf.mat && _isf.front) {
    _isf.front.then(OBF => { const m = v.components.get(OBF.LengthMeasurement); m.list.clear(); m.enabled = false; }).catch(() => {});
  }
  _isf.mat = false;
}

// ── Egenskaper ────────────────────────────────────────────────────────────────

function isfVaxlaEgenskaper() {
  _isf.egenskaper = !_isf.egenskaper;
  isvSparaVal('isf-egenskaper', _isf.egenskaper);
  isfRitaVerktyg();
  isfRitaEgenskaper();
}

// IFC-värdet i en egenskap eller kvantitet.
function isfVarde(p) {
  for (const k of ['NominalValue', 'LengthValue', 'AreaValue', 'VolumeValue', 'CountValue', 'WeightValue', 'TimeValue', 'Value']) {
    const v = p?.[k]?.value;
    if (v !== undefined && v !== null && v !== '') return typeof v === 'number' ? String(Math.round(v * 1000) / 1000).replace('.', ',') : String(v);
  }
  return '';
}

// Elementets egna attribut och dess egenskaps- och kvantitetsuppsättningar.
async function isfLasEgenskaper(m, localId) {
  const [data] = await m.getItemsData([localId], {
    attributesDefault: true,
    relations: { IsDefinedBy: { attributes: true, relations: true }, IsTypedBy: { attributes: true, relations: false },
                 ContainedInStructure: { attributes: true, relations: false }, DefinesOccurrence: { attributes: false, relations: false } },
  });
  const grupper = [];
  const egna = [];
  for (const [namn, v] of Object.entries(data || {})) {
    if (Array.isArray(v) || v?.value === undefined || v.value === null || v.value === '') continue;
    const visat = { _category: 'IFC-klass', _guid: 'GlobalId', _localId: 'Id i modellen' }[namn] || namn;
    egna.push([visat, String(v.value)]);
  }
  egna.sort((a, b) => (a[0] === 'Name' ? -1 : b[0] === 'Name' ? 1 : 0));
  grupper.push(['Element', egna]);
  const typ = data?.IsTypedBy?.[0];
  if (typ?.Name?.value) grupper.push(['Typ', [['Name', String(typ.Name.value)], ...(typ._category?.value ? [['IFC-klass', String(typ._category.value)]] : [])]]);
  const vaning = data?.ContainedInStructure?.[0];
  if (vaning?.Name?.value) grupper.push(['Placering', [['Våning / del', String(vaning.Name.value)]]]);
  for (const ps of data?.IsDefinedBy || []) {
    const rader = (ps.HasProperties || ps.Quantities || []).map(p => [String(p?.Name?.value ?? ''), isfVarde(p)]).filter(r => r[0]);
    if (rader.length) grupper.push([String(ps.Name?.value || 'Egenskaper'), rader]);
  }
  return { namn: egna.find(r => r[0] === 'Name')?.[1] || '', klass: egna.find(r => r[0] === 'IFC-klass')?.[1] || '', grupper };
}

async function isfRitaEgenskaper() {
  const panel = document.getElementById('isf-egenskaper');
  if (!panel) return;
  const visa = _isf.egenskaper && isfHarModell();
  panel.classList.toggle('hidden', !visa);
  // Vykuben flyttar sig undan för panelen.
  const kub = document.getElementById('isf-kub');
  if (kub) kub.style.right = visa ? '21rem' : '';
  // Verktygen hamnar mitt i det som är kvar av bilden.
  const verktyg = document.getElementById('isf-verktyg');
  if (verktyg) verktyg.style.left = visa ? 'calc(50% - 10.5rem)' : '';
  if (!visa) return;
  const huvud = (rubrik, under = '') => `
    <div class="shrink-0 flex items-start gap-2 px-3 py-2 border-b border-ads-border">
      <div class="min-w-0"><div class="font-semibold text-ads-text truncate">${rubrik}</div>${under ? `<div class="text-[11px] text-ads-muted truncate">${under}</div>` : ''}</div>
      <button onclick="isfVaxlaEgenskaper()" class="ml-auto text-ads-muted hover:text-ads-text" title="Stäng">✕</button>
    </div>`;
  const vald = _isf.vald;
  if (!vald) { panel.innerHTML = huvud('Egenskaper') + '<p class="p-3 text-ads-muted">Klicka på ett element i modellen.</p>'; return; }
  const nyckel = `${vald.modelId}|${vald.localId}`;
  panel.dataset.nyckel = nyckel;
  panel.innerHTML = huvud('Egenskaper') + '<p class="p-3 text-ads-muted">Läser…</p>';
  const m = _isf.varld.fm.list.get(vald.modelId);
  let e;
  try { e = await isfLasEgenskaper(m, vald.localId); } catch (err) { e = { fel: String(err.message || err) }; }
  if (panel.dataset.nyckel !== nyckel || _isf.vald !== vald) return;
  if (e.fel) { panel.innerHTML = huvud('Egenskaper') + `<p class="p-3 text-red-700">Kunde inte läsa egenskaperna: ${vkEsc(e.fel.slice(0, 160))}</p>`; return; }
  const fil = _isf.laddade.get(vald.modelId)?.namn || '';
  panel.innerHTML = huvud(vkEsc(e.namn || e.klass || 'Element'), vkEsc([e.klass, fil].filter(Boolean).join(' · '))) + `
    <div class="flex-1 min-h-0 overflow-y-auto">
      ${e.grupper.map(([grupp, rader]) => `
        <details open class="border-b border-ads-border/60">
          <summary class="px-3 py-1.5 cursor-pointer font-semibold text-ads-text bg-ads-gray/60">${vkEsc(grupp)}</summary>
          <table class="w-full table-fixed"><tbody>
            ${rader.map(([n, v]) => `<tr class="border-t border-ads-border/40 align-top">
              <td class="px-3 py-1 text-ads-muted w-2/5 break-words">${vkEsc(n)}</td>
              <td class="px-3 py-1 break-all">${v ? vkEsc(v) : '<span class="text-ads-muted">–</span>'}</td></tr>`).join('')}
          </tbody></table>
        </details>`).join('')}
    </div>`;
}

// ── Stänga ────────────────────────────────────────────────────────────────────

function isfStang() {
  _isfStartNr++;
  const v = _isf.varld;
  _isf.varld = null;
  _isf.startar = null;
  _isf.projektId = null;
  _isf.fel = null;
  _isf.laddade.clear();
  _isf.modellNr++;
  _isf.kartRam = null;
  _isf.vantar = false;
  _isf.krockar.clear();
  _isf.doldaElement.clear();
  _isf.isolerade = null;
  _isf.visat = null;
  _isf.laddaIgen = false;
  _isf.laddning = null;
  _isf.laddFel = [];
  _isf.snittArende = null;
  _isf.snittRort = false;
  _isf.mat = false;
  _isko.meny = null;
  _isko.kub = null;
  Object.assign(_iss, { lada: null, plan: [], klipp: [], grupp: null, delar: [], over: null, drag: null, fran: null });
  Object.assign(_iskv, { krock: null, nr: 0, farger: new Map(), malad: new Map(), grupp: null, laddar: false });
  _isf.vald = null;
  _isf.platser.clear();
  _isf.lage.clear();
  _isf.markor = null;
  if (!v) return;
  v.observer.disconnect();
  try { v.components.dispose(); } catch (err) { console.warn('Modellvisaren: stängning', err); }
}

// ── Modellerna sparas i webbläsaren (IndexedDB) ───────────────────────────────
// Nyckeln är Fragments-filens versions-id i ACC, så en ny version hämtas alltid.
// Högst ISF_CACHE_MAX byte; de som använts minst nyligen tas bort först. Det är
// projektets geometri på den egna datorn, som ACC:s egen synkning.

const ISF_CACHE_DB  = 'forma-lattmodell';
const ISF_CACHE_VANTA_MS = 2000;
const ISF_CACHE_MAX = 1.5 * 1024 * 1024 * 1024;

// 'frag' har filerna, 'info' deras storlek och när de användes senast. Då behöver
// inte alla filer läsas för att se hur mycket plats de tar.
// Har en annan flik en äldre version av appen öppen går databasen inte att byta
// förrän den stängs. Frågan ligger då kvar i webbläsarens kö, och nya frågor skulle
// vänta bakom den. Därför svaras det nej direkt tills just den frågan har gått fram.
function isfCacheDb() {
  if (!_isf.db) {
    _isf.db = new Promise((klar, fel) => {
      const r = indexedDB.open(ISF_CACHE_DB, 2);
      const nej = text => { const l = Promise.reject(new Error(text)); l.catch(() => {}); return l; };
      // Inget svar alls: samma sak som upptagen.
      const vakt = setTimeout(() => upptagen(), ISF_CACHE_VANTA_MS);
      const upptagen = () => { clearTimeout(vakt); fel(new Error('modellcachen är upptagen')); _isf.db = nej('modellcachen är upptagen'); };
      r.onupgradeneeded = () => {
        clearTimeout(vakt);
        for (const n of [...r.result.objectStoreNames]) r.result.deleteObjectStore(n);
        for (const n of ['frag', 'info']) r.result.createObjectStore(n, { keyPath: 'nyckel' });
      };
      r.onsuccess = () => {
        clearTimeout(vakt);
        const db = r.result;
        db.onversionchange = () => { db.close(); _isf.db = null; };
        klar(db);
        _isf.db = Promise.resolve(db);
      };
      r.onerror = () => { clearTimeout(vakt); fel(r.error); _isf.db = null; };
      r.onblocked = upptagen;
    });
  }
  return _isf.db;
}

function isfCacheTx(lage, gor) {
  return isfCacheDb().then(db => new Promise((klar, fel) => {
    const tx = db.transaction(['frag', 'info'], lage);
    const ut = gor(tx.objectStore('frag'), tx.objectStore('info'));
    tx.oncomplete = () => klar(ut instanceof IDBRequest ? ut.result : ut);
    tx.onerror = () => fel(tx.error);
    tx.onabort = () => fel(tx.error);
  }));
}

async function isfCacheHamta(nyckel) {
  const post = await isfCacheTx('readonly', s => s.get(nyckel));
  if (!post?.bytes?.byteLength) return null;
  isfCacheTx('readwrite', (s, info) => info.put({ nyckel, storlek: post.bytes.byteLength, anvand: Date.now() })).catch(() => {});
  return new Uint8Array(post.bytes);
}

async function isfCacheSpara(nyckel, bytes) {
  // Kopian tas direkt: visaren tar över bytes så fort modellen läses in.
  const kopia = bytes.slice().buffer;
  const alla = await isfCacheTx('readonly', (s, info) => info.getAll());
  let summa = kopia.byteLength + alla.reduce((s, p) => s + (p.nyckel === nyckel ? 0 : p.storlek || 0), 0);
  const bort = [];
  for (const p of alla.filter(p => p.nyckel !== nyckel).sort((a, b) => (a.anvand || 0) - (b.anvand || 0))) {
    if (summa <= ISF_CACHE_MAX) break;
    bort.push(p.nyckel);
    summa -= p.storlek || 0;
  }
  await isfCacheTx('readwrite', (s, info) => {
    for (const k of bort) { s.delete(k); info.delete(k); }
    s.put({ nyckel, bytes: kopia });
    info.put({ nyckel, storlek: kopia.byteLength, anvand: Date.now() });
  });
}
