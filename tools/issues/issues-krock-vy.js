// issues-krock-vy.js — visar krocken i den lätta modellen.
//
// Elementen färgas rött och grönt som i Model Coordination, linjen där de möts
// ritas gul, och omgivningen kan visas, tonas ner eller döljas. Vilka elementen
// är och var de möts räknas ut i issues-krock.js.
//
// Det som annars skyms (krocken inne i en vägg eller ovanför ett undertak)
// skymtar igenom: elementens kanter och en svag färg ritas en gång till i
// överlagret, ovanpå modellen men klippt av samma snitt.

const _iskv = {
  krock:  null,       // svaret från iskrKrockar
  nr:     0,          // krocken som visas
  farger: new Map(),  // modell-id → Map(element → '#färg'), läggs tillbaka när en markering tas bort (isfMarkera)
  grupp:  null,       // överlagrets linjer och ytor
  laddar: false,
  hopfalld: isvLasVal('isf-krock-hop', false),
};

const ISKV_FARG_A = '#E5322D';
const ISKV_FARG_B = '#1FA54A';
const ISKV_FARG_LINJE = '#FFD400';

// ── Omgivningen ───────────────────────────────────────────────────────────────

const ISKV_OMGIVNING = { visa: 'Visa', tona: 'Tona', dolj: 'Dölj' };

function iskvSattOmgivning(lage) {
  _isf.omgivning = lage;
  isvSparaVal('isf-omgivning', lage);
  iskvRitaKort();
  return iskvOmgivning();
}

// Lägger på omgivningens läge. Körs en åt gången, och bara det senaste valet
// räknas. Nedtoningen är ett läge i grafikkortet (setGhostItems) och kostar lika
// lite i en stor modell som i en liten.
let _iskvKo = Promise.resolve();

function iskvOmgivning() {
  _iskvKo = _iskvKo.then(iskvOmgivningNu).catch(err => console.warn('Modellvisaren: omgivning', err));
  return _iskvKo;
}

async function iskvOmgivningNu() {
  const v = _isf.varld;
  if (!v) return;
  const lage = _iskv.farger.size ? _isf.omgivning : 'visa';
  for (const m of v.fm.list.values()) {
    const info = _isf.laddade.get(m.modelId);
    const krock = [...(_iskv.farger.get(m.modelId)?.keys() || [])];
    if (lage === 'tona') await m.setGhostItems(krock, true);
    else m.clearGhost();
    // Synligheten: modellen dold i listan Modeller, omgivningen dold, och de
    // element användaren själv har dolt eller isolerat.
    const dold = _isf.dolda.has(m.modelId);
    const egna = _isf.doldaElement.get(m.modelId);
    const isolerade = _isf.isolerade;
    const nyckel = dold ? 'dold' : isolerade ? `iso${_isf.isolerNr}` : `${lage === 'dolj' ? `krock${krock.join()}` : 'allt'}|${egna ? [...egna].join() : ''}`;
    if (!info || info.synligt === nyckel) continue;
    if (dold) await m.setVisible(undefined, false);
    else if (isolerade || lage === 'dolj') {
      const kvar = isolerade ? [...(isolerade.get(m.modelId) || [])] : krock.filter(id => !egna?.has(id));
      await m.setVisible(undefined, false);
      if (kvar.length) await m.setVisible(kvar, true);
    } else {
      await m.setVisible(undefined, true);
      if (egna?.size) await m.setVisible([...egna], false);
    }
    info.synligt = nyckel;
  }
  await isfUppdatera();
}

// ── Krocken ───────────────────────────────────────────────────────────────────

async function iskvRensa() {
  const v = _isf.varld;
  iskvRensaLager();
  const farger = _iskv.farger;
  _iskv.farger = new Map();
  _iskv.krock = null;
  _iskv.nr = 0;
  _iskv.laddar = false;
  iskvRitaKort();
  if (!v || !farger.size) return;
  for (const [id, karta] of farger) await isfAterstallFarg(id, [...karta.keys()]);
}

function iskvRensaLager() {
  if (!_iskv.grupp) return;
  _iskv.grupp.removeFromParent();
  _iskv.grupp.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
  _iskv.grupp = null;
}

// Färgar alla ärendets krockande element och visar krock nummer nr. Svarar med
// krockens plats (iskrPlats).
async function iskvVisa(krock, nr = 0) {
  const v = _isf.varld;
  const ny = _iskv.krock !== krock;
  _iskv.krock = krock;
  _iskv.nr = nr;
  _iskv.laddar = false;
  const par = krock.par[nr];
  if (!par) { iskvRitaKort(); return null; }
  if (ny) {
    for (const p of krock.par) for (const [e, farg] of [[p.a, ISKV_FARG_A], [p.b, ISKV_FARG_B]]) {
      if (!e) continue;
      if (!_iskv.farger.has(e.modelId)) _iskv.farger.set(e.modelId, new Map());
      if (!_iskv.farger.get(e.modelId).has(e.localId)) _iskv.farger.get(e.modelId).set(e.localId, farg);
    }
    for (const [id, karta] of _iskv.farger) for (const farg of [ISKV_FARG_A, ISKV_FARG_B]) {
      await isfFargaElement(id, [...karta].filter(([, f]) => f === farg).map(([e]) => e), farg);
    }
  }
  const plats = await iskrPlats(par);
  await iskvLager(par, plats);
  iskvRitaKort();
  iskvLasNamn(par);
  return plats;
}

async function iskvLager(par, plats) {
  const v = _isf.varld;
  const T = v.THREE;
  const [ta, tb, linjer] = await Promise.all([
    par.a ? iskrTrianglar(par.a) : null,
    par.b ? iskrTrianglar(par.b) : null,
    plats.linjer?.length ? iskvTjockaLinjer(plats.linjer) : null,
  ]);
  if (_iskv.krock?.par[_iskv.nr] !== par || _isf.varld !== v) return;
  iskvRensaLager();
  const g = _iskv.grupp = new T.Group();
  // Samma lista som renderaren klipper med, så att lagret följer snittet.
  const klipp = v.world.renderer.clippingPlanes;
  for (const [t, farg] of [[ta, ISKV_FARG_A], [tb, ISKV_FARG_B]]) {
    if (!t) continue;
    const geo = new T.BufferGeometry();
    // Lagret ligger relativt elementets mitt, för precisionens skull.
    const mitt = t.lada.getCenter(new T.Vector3());
    const pos = new Float32Array(t.tri.length);
    for (let i = 0; i < pos.length; i += 3) { pos[i] = t.tri[i] - mitt.x; pos[i + 1] = t.tri[i + 1] - mitt.y; pos[i + 2] = t.tri[i + 2] - mitt.z; }
    geo.setAttribute('position', new T.BufferAttribute(pos, 3));
    const yta = new T.Mesh(geo, new T.MeshBasicMaterial({ color: farg, transparent: true, opacity: 0.16, depthTest: false, depthWrite: false, clippingPlanes: klipp }));
    const kant = new T.LineSegments(new T.EdgesGeometry(geo, 30), new T.LineBasicMaterial({ color: farg, transparent: true, opacity: 0.95, depthTest: false, clippingPlanes: klipp }));
    yta.position.copy(mitt);
    kant.position.copy(mitt);
    yta.renderOrder = 1;
    kant.renderOrder = 2;
    g.add(yta, kant);
  }
  if (linjer) { linjer.renderOrder = 3; linjer.material.clippingPlanes = klipp; g.add(linjer); }
  v.over.add(g);
  v.rita();
}

// Skärningslinjen, fyra bildpunkter tjock.
async function iskvTjockaLinjer(punkter) {
  const v = _isf.varld;
  const [{ LineSegments2 }, { LineSegmentsGeometry }, { LineMaterial }] = await Promise.all([
    import('three/examples/jsm/lines/LineSegments2.js'), import('three/examples/jsm/lines/LineSegmentsGeometry.js'), import('three/examples/jsm/lines/LineMaterial.js')]);
  const o = punkter.slice(0, 3);
  const geo = new LineSegmentsGeometry();
  geo.setPositions(Float32Array.from(punkter, (x, i) => x - o[i % 3]));
  const m = new LineMaterial({ color: ISKV_FARG_LINJE, linewidth: 4, depthTest: false, transparent: true });
  m.resolution.set(v.behallare.clientWidth, v.behallare.clientHeight);
  const l = new LineSegments2(geo, m);
  l.position.fromArray(o);
  return l;
}

// Elementens namn och klass ur den lätta modellen.
async function iskvLasNamn(par) {
  if (par.namn) return;
  const las = async e => {
    if (!e) return null;
    const [d] = await _isf.varld.fm.list.get(e.modelId).getItemsData([e.localId], { attributesDefault: true }).catch(() => []);
    return { namn: d?.Name?.value || '', klass: d?._category?.value || '', fil: _isf.laddade.get(e.modelId)?.namn || '' };
  };
  par.namn = await Promise.all([las(par.a), las(par.b)]);
  iskvRitaKort();
}

function iskvSteg(riktning) {
  const k = _iskv.krock;
  if (!k?.par.length) return;
  iskvVisaNr((_iskv.nr + riktning + k.par.length) % k.par.length);
}

async function iskvVisaNr(nr) {
  const k = _iskv.krock;
  const plats = await iskvVisa(k, nr);
  if (plats && _iskv.krock === k) isfTillKrock(plats, true);
}

// ── Kortet uppe till vänster ──────────────────────────────────────────────────

function iskvRitaKort() {
  const ruta = document.getElementById('isf-krock');
  if (!ruta) return;
  const k = _iskv.krock;
  if (!_iskv.laddar && !k) { ruta.innerHTML = ''; return; }
  const ram = inne => `<div class="w-80 bg-white/95 border border-ads-border rounded shadow-lg text-xs">${inne}</div>`;
  if (_iskv.laddar) { ruta.innerHTML = ram('<div class="px-3 py-2 text-ads-muted">Letar upp krocken…</div>'); return; }
  const par = k.par[_iskv.nr];
  if (!par) {
    ruta.innerHTML = ram(`<div class="px-3 py-2 text-ads-muted">${k.fel ? `Krocken kunde inte läsas ur Model Coordination: ${vkEsc(k.fel)}`
      : k.totalt ? 'Elementen som krockar finns inte i den lätta modellen. Kontrollera att deras IFC-filer ingår.' : 'Ärendet är inte kopplat till någon krock.'}</div>`);
    return;
  }
  const s = par.skarning;
  const cm = m => m >= 0.1 ? `${m.toFixed(2).replace('.', ',')} m` : `${Math.max(1, Math.round(m * 1000))} mm`;
  const lage = !s ? '' : s.typ === 'skar' ? 'Den gula linjen visar var ytorna möts.' : s.typ === 'inuti' ? 'Det ena elementet ligger helt inne i det andra.'
    : s.typ === 'nara' ? `Elementen rör inte varandra i den här versionen. Avstånd ungefär ${cm(s.avstand)}.` : 'Bara det ena elementet finns i den lätta modellen.';
  const sida = (farg, e, namnMc, d, bokstav) => `
    <button ${e ? `onclick="iskvValj('${bokstav}')"` : 'disabled'} title="${e ? 'Markera elementet och se dess egenskaper' : ''}"
            class="w-full text-left flex items-start gap-2 px-3 py-1.5 ${e ? 'hover:bg-ads-gray' : 'opacity-60'}">
      <span class="shrink-0 mt-0.5 w-3 h-3 rounded-sm" style="background:${farg}"></span>
      <span class="min-w-0">
        <span class="block truncate font-medium text-ads-text">${vkEsc(d?.namn || namnMc || d?.klass || (e ? '…' : 'Okänt element'))}</span>
        <span class="block truncate text-[11px] text-ads-muted">${e ? vkEsc([d?.klass, d?.fil].filter(Boolean).join(' · ')) : 'Finns inte i den lätta modellen'}</span>
      </span></button>`;
  const antal = k.par.length;
  ruta.innerHTML = ram(`
    <div class="flex items-center gap-2 px-3 py-1.5 border-b border-ads-border/60">
      <span class="font-semibold text-ads-text">${k.kalla === 'geometri' ? 'Trolig krock' : 'Krock'}</span>
      ${antal > 1 ? `<span class="flex items-center text-ads-muted"><button onclick="iskvSteg(-1)" class="px-1 hover:text-ads-text" title="Föregående krock i ärendet">‹</button>${_iskv.nr + 1} av ${antal}<button onclick="iskvSteg(1)" class="px-1 hover:text-ads-text" title="Nästa krock i ärendet">›</button></span>` : ''}
      <span class="flex-1"></span>
      <button onclick="iskvVaxlaKort()" class="text-ads-muted hover:text-ads-text" title="${_iskv.hopfalld ? 'Visa mer' : 'Visa mindre'}">${_iskv.hopfalld ? '▾' : '▴'}</button>
    </div>
    ${_iskv.hopfalld ? '' : `
      <div class="py-1">${sida(ISKV_FARG_A, par.a, par.namnA, par.namn?.[0], 'a')}${sida(ISKV_FARG_B, par.b, par.namnB, par.namn?.[1], 'b')}</div>
      <div class="px-3 pb-2 text-[11px] text-ads-muted">${lage}
        ${k.kalla === 'geometri' ? 'Uträknad ur modellen vid nålen, eftersom clashgruppen saknas eller inte gick att matcha.' : ''}
        ${k.totalt > antal ? `${k.totalt - antal} av ärendets ${k.totalt} krockar kan inte visas.` : ''}</div>`}
    <div class="flex items-center gap-2 px-3 py-1.5 border-t border-ads-border/60">
      <span class="text-ads-muted">Omgivning</span>
      <span class="flex border border-ads-border rounded overflow-hidden divide-x divide-ads-border">
        ${Object.entries(ISKV_OMGIVNING).map(([l, t]) => `<button onclick="iskvSattOmgivning('${l}')" class="px-2 py-0.5 ${_isf.omgivning === l ? 'bg-ads-blue text-white' : 'hover:bg-ads-gray'}">${t}</button>`).join('')}
      </span>
      <span class="flex-1"></span>
      <button onclick="iskvZooma()" class="text-ads-blue hover:underline whitespace-nowrap" title="Närbild på stället där elementen möts">Zooma hit</button>
    </div>`);
}

function iskvVaxlaKort() {
  _iskv.hopfalld = !_iskv.hopfalld;
  isvSparaVal('isf-krock-hop', _iskv.hopfalld);
  iskvRitaKort();
}

function iskvValj(bokstav) {
  const e = _iskv.krock?.par[_iskv.nr]?.[bokstav];
  if (!e) return;
  if (!_isf.egenskaper) isfVaxlaEgenskaper();
  isfMarkera({ modelId: e.modelId, localId: e.localId });
}

// Närbild: krockens egen låda med lite luft, i nuvarande blickriktning.
function iskvZooma() {
  const s = _iskv.krock?.par[_iskv.nr]?.skarning;
  if (s) isfZoomaTillLada(s.lada.clone().expandByScalar(0.4));
}
