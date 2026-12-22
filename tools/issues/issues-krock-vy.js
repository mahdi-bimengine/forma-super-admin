// issues-krock-vy.js — visar ärendets element i den lätta modellen, så att det går
// att se om krocken är löst.
//
// Elementen färgas rött och grönt som i Model Coordination, linjen där de möts
// ritas gul, och omgivningen kan visas, tonas ner eller döljas. Kortet säger om
// elementen fortfarande går in i varandra, och hur ny modellen är jämfört med
// ärendet. Vilka elementen är avgörs i issues-krock.js.
//
// Det som annars skyms (krocken inne i en vägg eller ovanför ett undertak)
// skymtar igenom: elementens kanter och en svag färg ritas en gång till i
// överlagret, ovanpå modellen men klippt av samma snitt.

const _iskv = {
  krock:  null,       // svaret från iskrKrockar
  nr:     0,          // krocken som visas
  malad:  new Map(),  // detsamma som farger, men det som faktiskt är målat just nu (iskvMala)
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
  _iskvNr++;
  iskvRensaLager();
  _iskv.farger = new Map();
  _iskv.krock = null;
  _iskv.nr = 0;
  _iskv.laddar = false;
  iskvRitaKort();
  await iskvMala();
}

let _iskvNr = 0;   // räknas upp vid varje byte av krock; en äldre körning slutar då

// Målar om så att modellen stämmer med _iskv.farger. En körning åt gången, så att
// ett snabbt byte av ärende aldrig lämnar kvar det förra ärendets rött och grönt.
let _iskvMalKo = Promise.resolve();

function iskvMala() {
  _iskvMalKo = _iskvMalKo.then(async () => {
    if (!_isf.varld) return;
    const ska = _iskv.farger, ar = _iskv.malad;
    for (const [id, karta] of ar) {
      const bort = [...karta.keys()].filter(e => !ska.get(id)?.has(e));
      if (!bort.length) continue;
      bort.forEach(e => karta.delete(e));
      await isfAterstallFarg(id, bort);
    }
    for (const [id, karta] of ska) for (const farg of [ISKV_FARG_A, ISKV_FARG_B]) {
      if (!ar.has(id)) ar.set(id, new Map());
      const nya = [...karta].filter(([e, f]) => f === farg && ar.get(id).get(e) !== f).map(([e]) => e);
      if (!nya.length) continue;
      nya.forEach(e => ar.get(id).set(e, farg));
      await isfFargaElement(id, nya, farg);
    }
  }).catch(err => console.warn('Modellvisaren: krockens färger', err));
  return _iskvMalKo;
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
  const min = ++_iskvNr;
  _iskv.krock = krock;
  _iskv.nr = nr;
  _iskv.laddar = false;
  const par = krock.par[nr];
  if (!par) { iskvRitaKort(); return null; }
  // Krocken som visas bestämmer: ett element kan vara rött i en krock och grönt i nästa.
  const farger = new Map();
  for (const p of [par, ...krock.par]) for (const [e, farg] of [[p.a, ISKV_FARG_A], [p.b, ISKV_FARG_B]]) {
    if (!e) continue;
    if (!farger.has(e.modelId)) farger.set(e.modelId, new Map());
    if (!farger.get(e.modelId).has(e.localId)) farger.get(e.modelId).set(e.localId, farg);
  }
  for (const e of par.flera || []) {
    if (!farger.has(e.modelId)) farger.set(e.modelId, new Map());
    farger.get(e.modelId).set(e.localId, ISKV_FARG_A);
  }
  _iskv.farger = farger;
  await iskvMala();
  if (min !== _iskvNr) return null;
  const plats = await iskrPlats(par);
  if (min !== _iskvNr) return null;
  await iskvLager(par, plats);
  if (min !== _iskvNr) return null;
  iskvRitaKort();
  iskvLasNamn(par).catch(() => {});   // visaren kan ha stängts
  return plats;
}

async function iskvLager(par, plats) {
  const v = _isf.varld;
  const T = v.THREE;
  const element = par.flera ? par.flera.map(e => [e, ISKV_FARG_A]) : [[par.a, ISKV_FARG_A], [par.b, ISKV_FARG_B]];
  const [ytor, linjer] = await Promise.all([
    Promise.all(element.filter(([e]) => e).map(async ([e, farg]) => [await iskrTrianglar(e), farg])),
    plats.linjer?.length ? iskvTjockaLinjer(plats.linjer) : null,
  ]);
  if (_iskv.krock?.par[_iskv.nr] !== par || _isf.varld !== v) return;
  iskvRensaLager();
  const g = _iskv.grupp = new T.Group();
  // Samma lista som renderaren klipper med, så att lagret följer snittet.
  const klipp = v.world.renderer.clippingPlanes;
  for (const [t, farg] of ytor) {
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
  const v = _isf.varld;
  par.namn = await Promise.all([las(par.a), las(par.b)]);
  if (_isf.varld !== v) return;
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
  if (_iskv.laddar) { ruta.innerHTML = ram('<div class="px-3 py-2 text-ads-muted">Letar upp ärendets element…</div>'); return; }
  // Autodesk svarade inte: säg det, och låt det gå att fråga igen.
  const felText = k.fel ? `Det andra elementet kunde inte läsas ur Model Coordination (${vkEsc(k.fel)}). <button onclick="iskvForsokIgen()" class="text-ads-blue hover:underline">Försök igen</button>` : '';
  const par = k.par[_iskv.nr];
  if (!par) {
    ruta.innerHTML = ram(`<div class="px-3 py-2 text-ads-muted">${k.fel ? felText
      : k.totalt && _isf.laddar ? 'Letar efter elementen medan modellerna laddas…'
      : k.formlost ? 'Ärendets element har ingen egen form i modellen (till exempel en våning eller en trappa), så läget går inte att avgöra.'
      : k.osaker ? iskvOsakerText()
      : k.totalt ? 'Ärendets element finns inte i den lätta modellen. De kan vara borttagna, eller så ingår inte deras IFC-filer.' : k.trasigVy ? 'Ärendets vy i BCF-filen är trasig och gick inte att läsa, så elementen är inte kända.' : k.kalla === 'bcf' ? 'BCF-filen anger inget element för ärendet.' : 'Ärendet anger inget element.'}</div>`);
    return;
  }
  const s = par.skarning;
  const cm = m => m >= 0.1 ? `${m.toFixed(2).replace('.', ',')} m` : `${Math.max(1, Math.round(m * 1000))} mm`;
  const gomd = [par.a, par.b].some(e => e && _isf.dolda.has(e.modelId));
  // Filer som inte går att lägga rätt mot varandra ger inget omdöme.
  const plats = par.a && par.b ? isfSammaPlats(par.a.modelId, par.b.modelId) : 'ja';
  // [färg, text]: rött = går in i varandra, gult = nuddar, grönt = går inte in i varandra.
  const [prick, lage] = !s ? ['', '']
    : plats === 'nej' ? ['', iskvPlatsText(par)]
    : plats === 'antas' && iskrOmdome(par) !== 'in' ? ['', `Det går inte att avgöra om elementen går in i varandra. ${iskvUtanKarta(par)} saknar georeferens. Har filen samma nollpunkt som de andra går de inte in i varandra.`]
    : s.typ === 'skar' && s.djupt ? [ISKV_FARG_A, 'Elementen går fortfarande in i varandra. Den gula linjen visar var.']
    : s.typ === 'inuti' ? [ISKV_FARG_A, 'Det ena elementet ligger fortfarande helt inne i det andra.']
    : s.typ === 'skar' && s.djupt === null ? ['', 'Elementens ytor möts, men det går inte att avgöra om de går in i varandra eller bara nuddar.']
    : s.oppen ? ['', `Elementens ytor möts inte (avstånd ${s.avstand === null ? `högst ${cm(s.hogst)}` : cm(s.avstand)}), men det ena kan ligga inne i det andra. Det andra är inte helt slutet i modellen (en yta utan tjocklek, eller hål i formen), så det går inte att avgöra om de går in i varandra.`]
    : s.typ === 'skar' || (s.typ === 'nara' && s.avstand !== null && s.avstand < 0.0005) ? ['#F28C0F', 'Elementen nuddar varandra, men går inte in i varandra.']
    : s.typ === 'nara' ? [ISKV_FARG_B, `Elementen går inte in i varandra i den här versionen. Avstånd ${s.avstand === null ? `högst ${cm(s.hogst)}` : cm(s.avstand)}.`]
    : par.flera ? ['', 'Ärendet har för många element för att veta vilka som hör ihop. De visas utan omdöme.']
    : ['', _isf.laddar ? 'Letar efter det andra elementet medan modellerna laddas…'
      : par.formlost ? 'Det andra elementet har ingen egen form i modellen (till exempel en våning eller en trappa), så läget går inte att avgöra.'
      : k.kalla === 'nal' || (k.kalla === 'bcf' && !par.saknad) ? (k.fel ? '' : k.kalla === 'bcf' ? 'BCF-filen anger bara det här elementet.' : 'Ärendet anger bara det här elementet.')
      : iskvSaknasText(par)];
  const sida = (farg, e, namnMc, d, bokstav) => `
    <button ${e ? `onclick="iskvValj('${bokstav}')"` : 'disabled'} title="${e ? 'Markera elementet och se dess egenskaper' : ''}"
            class="w-full text-left flex items-start gap-2 px-3 py-1.5 ${e ? 'hover:bg-ads-gray' : 'opacity-60'}">
      <span class="shrink-0 mt-0.5 w-3 h-3 rounded-sm" style="background:${farg}"></span>
      <span class="min-w-0">
        <span class="block truncate font-medium text-ads-text">${vkEsc(d?.namn || namnMc || d?.klass || (e ? '…' : 'Okänt element'))}</span>
        <span class="block truncate text-[11px] text-ads-muted">${e ? vkEsc([d?.klass, d?.fil].filter(Boolean).join(' · ')) : par.formlost ? 'Har ingen egen form i modellen' : par.osaker ? 'Går inte att peka ut säkert' : 'Finns inte i den lätta modellen'}</span>
      </span></button>`;
  const antal = k.par.length;
  const ensam = par.flera ? false : !par.b && !par.formlost && (k.kalla === 'nal' || (k.kalla === 'bcf' && !par.saknad));
  ruta.innerHTML = ram(`
    <div class="flex items-center gap-2 px-3 py-1.5 border-b border-ads-border/60">
      <span class="font-semibold text-ads-text">Ärendets element</span>
      ${antal > 1 ? `<span class="flex items-center text-ads-muted"><button onclick="iskvSteg(-1)" class="px-1 hover:text-ads-text" title="Ärendets föregående par av element">‹</button>${_iskv.nr + 1} av ${antal}<button onclick="iskvSteg(1)" class="px-1 hover:text-ads-text" title="Ärendets nästa par av element">›</button></span>` : ''}
      <span class="flex-1"></span>
      <button onclick="iskvVaxlaKort()" class="text-ads-muted hover:text-ads-text" title="${_iskv.hopfalld ? 'Visa mer' : 'Visa mindre'}">${_iskv.hopfalld ? '▾' : '▴'}</button>
    </div>
    ${_iskv.hopfalld ? '' : `
      ${par.flera ? `<div class="px-3 pt-2 pb-1 flex items-center gap-2 font-medium text-ads-text"><span class="shrink-0 w-3 h-3 rounded-sm" style="background:${ISKV_FARG_A}"></span>${par.flera.length} element</div>` : `<div class="py-1">${sida(ISKV_FARG_A, par.a, par.namnA, par.namn?.[0], 'a')}${ensam ? '' : sida(ISKV_FARG_B, par.b, par.namnB, par.namn?.[1], 'b')}</div>`}
      ${lage ? `<div class="px-3 pb-2 flex items-start gap-2 text-ads-text">${prick ? `<span class="shrink-0 mt-1 w-2.5 h-2.5 rounded-full" style="background:${prick}"></span>` : ''}<span>${lage}</span></div>` : ''}
      <div class="px-3 pb-2 text-[11px] text-ads-muted space-y-1">${gomd ? '<div>En av modellerna är dold i listan Modeller, så bara elementets kanter syns.</div>' : ''}
        ${felText ? `<div>${felText}</div>` : ''}
        ${plats === 'antas' && iskrOmdome(par) === 'in' ? `<div>${iskvUtanKarta(par)} saknar georeferens och antas ha samma nollpunkt som de andra filerna.</div>` : ''}
        ${k.notis ? `<div>${vkEsc(k.notis)}</div>` : ''}
        ${k.totalt > antal ? `<div>${k.totalt - antal} av ärendets ${k.totalt} par kan inte visas.</div>` : ''}
        ${iskvVersionHtml(par)}</div>`}
    <div class="flex items-center gap-2 px-3 py-1.5 border-t border-ads-border/60">
      <span class="text-ads-muted">Omgivning</span>
      <span class="flex border border-ads-border rounded overflow-hidden divide-x divide-ads-border">
        ${Object.entries(ISKV_OMGIVNING).map(([l, t]) => `<button onclick="iskvSattOmgivning('${l}')" class="px-2 py-0.5 ${_isf.omgivning === l ? 'bg-ads-blue text-white' : 'hover:bg-ads-gray'}">${t}</button>`).join('')}
      </span>
      <span class="flex-1"></span>
      <button onclick="iskvZooma()" class="text-ads-blue hover:underline whitespace-nowrap" title="Närbild på stället där elementen är närmast varandra">Zooma hit</button>
    </div>`);
}

// Varför det andra elementet inte syns: borttaget ur filen, eller så saknas filen.
function iskvUtanKarta(par) {
  return [par.a, par.b].map(e => _isf.laddade.get(e.modelId)).filter(x => x?.grupp === -1).map(x => vkEsc(x.namn)).join(' och ');
}

function iskvPlatsText(par) {
  const utan = iskvUtanKarta(par), namn = [par.a, par.b].map(e => vkEsc(_isf.laddade.get(e.modelId)?.namn || '')).join(' och ');
  return `${namn} går inte att lägga säkert mot varandra, så det går inte att avgöra om elementen går in i varandra. ${utan
    ? isfKartRam().lika ? `${utan} saknar georeferens och hamnar långt från de andra.` : `${utan} saknar georeferens, och de andra filerna har olika.` : 'Deras georeferenser ligger mer än 10 mil isär.'}`;
}

function iskvOsakerText() {
  return 'Elementets Revit-nummer finns i modellen, men ärendet säger inte säkert vilken fil det hör till. Det kan vara fel element, så det visas inte.';
}

function iskvSaknasText(par) {
  if (par.osaker) return iskvOsakerText();
  const fil = par.a ? par.filB : par.filA;
  const f = fil && ilmFiler(_isf.projektId).find(x => x.ifc.itemId === fil);
  return f ? `Det andra elementet finns inte kvar i ${vkEsc(f.ifc.namn)}. Det är borttaget eller har fått ett nytt id.`
    : 'Det andra elementet finns inte i den lätta modellen. Det kan vara borttaget, eller så ingår inte dess IFC-fil.';
}

// Vilken version av filerna som visas, och om den är nyare än ärendet. Är den äldre
// finns inget nytt att kontrollera än.
function iskvVersionHtml(par) {
  const pid = _isf.projektId, skapat = _isv.aktiv?.skapat || '';
  const filer = [...new Set((par.flera || [par.a, par.b]).filter(Boolean).map(e => e.modelId))].map(id => ilmFiler(pid).find(f => f.ifc.itemId === id)).filter(Boolean);
  return filer.map(f => {
    const datum = ilmIfcDatum(pid, f);
    const jamfor = !datum || !skapat ? '' : Date.parse(datum) > Date.parse(skapat) ? '<span style="color:#15803D">nyare än ärendet</span>' : '<span style="color:#B45309">äldre än ärendet</span>';
    return `<div>${vkEsc(f.ifc.namn)}: ${[f.ifc.version != null ? `version ${f.ifc.version}` : '', datum ? new Date(datum).toLocaleDateString('sv-SE') : '', jamfor].filter(Boolean).join(', ')}${ilmArInaktuell(pid, f) && !ilmGammaltFormat(f)
      ? `. <button onclick="ilmOppna('${vkEsc(pid)}')" class="text-ads-blue hover:underline">Nyare version finns i ACC</button>` : ''}</div>`;
  }).join('');
}

function iskvForsokIgen() {
  apsFragaIgen();
  if (_isv.aktiv) _iskr.vila.delete(_isv.aktiv.projektId);
  if (_isv.aktiv) isfGaTillArende(_isv.aktiv, _isv.lank, false, true);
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
