// issues-snitt.js — snitt i den lätta modellen: en snittlåda och fria snittplan
// som går att dra och vrida direkt i vyn, som Section i Autodesks visare.
//
// Lådan har sex pilar (en per sida) och ett runt handtag som vrider den kring
// lodlinjen, så att den kan följa ett snett hus. Ett plan har en pil som flyttar
// det och två bågar som lutar det. Handtagen är lika stora på skärmen på alla
// avstånd och ritas i ett eget lager ovanpå modellen (isfOverlagg), så att de
// varken skyms eller klipps av snittet självt.
//
// Planen ligger i renderarens lista (world.renderer.clippingPlanes). Samma lista
// får varje modell (useClippingPlanes), så Fragments hoppar över allt utanför
// snittet i stället för att rita det: ett ärende med en låda på några meter
// kostar lika lite i ett stort projekt som i ett litet.
//
// three.js behåller sidan som planets normal pekar mot.

const _iss = {
  lada:    null,     // { mitt: Vector3, halv: Vector3, vrid: radianer kring Y }
  plan:    [],       // [{ punkt, normal, radie }]
  valt:    0,        // planet som "Vänd" och "Ta bort" gäller
  klipp:   [],       // THREE.Plane som ligger i renderaren nu
  handtag: true,     // syns handtagen?
  grupp:   null,     // THREE.Group i överlagret
  delar:   [],       // [{ traff: Mesh, synlig: Mesh, slag, index }] det som går att ta i
  over:    null,     // delen under musen
  drag:    null,
  fran:    null,     // väntar på klick på en yta (snitt från yta)
};

const ISS_FARG      = 0x0696D7;
const ISS_FARG_OVER = 0xF59E0B;
const ISS_MINST_M   = 0.05;   // lådans minsta halva sida
const ISS_PIL_PX    = 46;     // handtagens storlek på skärmen

function issAktivt() {
  return !!_iss.lada || _iss.plan.length > 0;
}

// Lådans läge. vrid behålls inte mellan ärenden.
function issSattLada(box, vrid = 0) {
  const T = _isf.varld.THREE;
  if (box.isEmpty()) return;
  const halv = box.getSize(new T.Vector3()).multiplyScalar(0.5);
  halv.set(Math.max(halv.x, ISS_MINST_M), Math.max(halv.y, ISS_MINST_M), Math.max(halv.z, ISS_MINST_M));
  _iss.plan = [];
  _iss.lada = { mitt: box.getCenter(new T.Vector3()), halv, vrid };
  issBygg();
}

// Plan i stället för låda. plan = [{ punkt, normal }].
function issSattPlan(plan, valt = plan.length - 1) {
  _iss.lada = null;
  _iss.plan = plan.map(p => ({ punkt: p.punkt.clone(), normal: p.normal.clone().normalize(), radie: p.radie || issPlanRadie() }));
  _iss.valt = Math.max(0, valt);
  issBygg();
}

// Lägger till ett plan. En låda ersätts, andra plan ligger kvar.
function issLaggTillPlan(punkt, normal) {
  issSattPlan([..._iss.plan, { punkt, normal }]);
}

function issRensa() {
  _iss.lada = null;
  _iss.plan = [];
  _iss.fran = null;
  issBygg();
}

function issVand() {
  const p = _iss.plan[_iss.valt];
  if (!p) return;
  p.normal.negate();
  _isf.snittRort = true;
  issBygg();
}

function issTaBortPlan() {
  _iss.plan.splice(_iss.valt, 1);
  _isf.snittRort = true;
  _iss.valt = Math.max(0, _iss.plan.length - 1);
  issBygg();
}

function issVisaHandtag(pa) {
  _iss.handtag = pa;
  if (_iss.grupp) _iss.grupp.visible = pa;
  _isf.varld?.rita();
}

// Så stort ritas planet: som det man ser, men aldrig större än modellen.
function issPlanRadie() {
  const v = _isf.varld;
  const c = v.world.camera.controls;
  const T = v.THREE;
  const syns = c.getPosition(new T.Vector3()).distanceTo(c.getTarget(new T.Vector3())) * 0.35;
  const hel = isfModellernasLada();
  const max = hel.isEmpty() ? 50 : hel.getSize(new T.Vector3()).length() / 2;
  return Math.min(max, Math.max(1, syns));
}

// ── Planen i renderaren ───────────────────────────────────────────────────────

const ISS_SIDOR = [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]];   // axel, riktning

function issAxel(axel, vrid) {
  const V = _isf.varld.THREE.Vector3;
  const a = axel === 0 ? new V(1, 0, 0) : axel === 1 ? new V(0, 1, 0) : new V(0, 0, 1);
  return a.applyAxisAngle(new V(0, 1, 0), vrid);
}

// Räknar om planen. Antalet plan ändras bara i issBygg; under ett drag flyttas
// de på plats, vilket inte kräver att materialen byggs om.
function issUppdateraPlan() {
  const v = _isf.varld;
  const mal = [];
  if (_iss.lada) {
    const { mitt, halv, vrid } = _iss.lada;
    for (const [axel, rikt] of ISS_SIDOR) {
      const n = issAxel(axel, vrid).multiplyScalar(rikt);
      mal.push([n.clone().negate(), mitt.clone().addScaledVector(n, halv.getComponent(axel))]);
    }
  } else for (const p of _iss.plan) mal.push([p.normal, p.punkt]);

  const r = v.world.renderer;
  while (_iss.klipp.length > mal.length) r.setPlane(false, _iss.klipp.pop());
  mal.forEach(([n, p], i) => {
    if (!_iss.klipp[i]) { _iss.klipp[i] = new v.THREE.Plane(); _iss.klipp[i].setFromNormalAndCoplanarPoint(n, p); r.setPlane(true, _iss.klipp[i]); }
    else _iss.klipp[i].setFromNormalAndCoplanarPoint(n, p);
  });
  isfUppdateraSnart();
}

// ── Handtagen ─────────────────────────────────────────────────────────────────

function issBygg() {
  const v = _isf.varld;
  if (!v) return;
  issUppdateraPlan();
  issRivHandtag();
  if (issAktivt()) {
    const T = v.THREE;
    const g = _iss.grupp = new T.Group();
    g.visible = _iss.handtag;
    const linje = new T.LineBasicMaterial({ color: ISS_FARG, transparent: true, opacity: 0.9, depthTest: false });
    if (_iss.lada) {
      const kanter = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(2, 2, 2)), linje);
      kanter.name = 'lada';
      g.add(kanter);
      ISS_SIDOR.forEach((_, i) => issLaggTill(g, 'sida', i, issPil()));
      issLaggTill(g, 'vrid', 0, issVridring());
    } else {
      _iss.plan.forEach((p, i) => {
        const ram = new T.Group();
        ram.name = `plan${i}`;
        const yta = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ color: ISS_FARG, transparent: true, opacity: 0.07, side: T.DoubleSide, depthTest: false, depthWrite: false }));
        ram.add(yta, new T.LineSegments(new T.EdgesGeometry(new T.PlaneGeometry(2, 2)), linje));
        g.add(ram);
        issLaggTill(g, 'flytta', i, issPil());
        issLaggTill(g, 'luta', i * 2, issBage());
        issLaggTill(g, 'luta', i * 2 + 1, issBage());
      });
    }
    v.over.add(g);
    issPlacera();
  }
  isfRitaVerktyg();
  v.rita();
}

function issRivHandtag() {
  _iss.delar = [];
  _iss.over = null;
  if (!_iss.grupp) return;
  _iss.grupp.removeFromParent();
  _iss.grupp.traverse(o => { o.geometry?.dispose(); [].concat(o.material || []).forEach(m => m.dispose()); });
  _iss.grupp = null;
}

// Ett handtag: det som syns, och en större osynlig kropp som är lätt att träffa.
function issLaggTill(g, slag, index, form) {
  const h = new (_isf.varld.THREE.Group)();
  h.add(form.synlig, form.traff);
  h.userData = { slag, index };
  g.add(h);
  _iss.delar.push({ h, synlig: form.synlig, traff: form.traff, slag, index });
}

function issMaterial() {
  return new (_isf.varld.THREE.MeshBasicMaterial)({ color: ISS_FARG, depthTest: false, transparent: true });
}

function issOsynlig(geo) {
  const T = _isf.varld.THREE;
  const m = new T.Mesh(geo, new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false, side: T.DoubleSide }));
  return m;
}

// Pil längs +Y, en enhet lång.
function issPil() {
  const T = _isf.varld.THREE;
  const m = issMaterial();
  const synlig = new T.Group();
  const skaft = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, 0.6, 12), m);
  skaft.position.y = 0.3;
  const spets = new T.Mesh(new T.ConeGeometry(0.14, 0.4, 20), m);
  spets.position.y = 0.8;
  synlig.add(skaft, spets);
  const traff = issOsynlig(new T.CylinderGeometry(0.24, 0.24, 1.15, 8));
  traff.position.y = 0.55;
  return { synlig, traff };
}

// Kvarts båge i XY-planet kring origo.
function issBage() {
  const T = _isf.varld.THREE;
  const b = Math.PI / 5;
  const vrid = g => { g.rotateZ(Math.PI / 2 - b); return g; };
  return { synlig: new T.Mesh(vrid(new T.TorusGeometry(1.25, 0.035, 8, 24, 2 * b)), issMaterial()), traff: issOsynlig(vrid(new T.TorusGeometry(1.25, 0.16, 6, 12, 2 * b))) };
}

// Liggande ring som vrider lådan.
function issVridring() {
  const T = _isf.varld.THREE;
  const plan = g => { g.rotateX(Math.PI / 2); return g; };
  const synlig = new T.Group();
  const m = issMaterial();
  synlig.add(new T.Mesh(plan(new T.TorusGeometry(0.32, 0.045, 8, 32)), m), new T.Mesh(new T.SphereGeometry(0.11, 16, 12), m));
  return { synlig, traff: issOsynlig(new T.SphereGeometry(0.42, 12, 8)) };
}

// Hur många meter en skärmpunkt motsvarar vid punkten.
function issMeterPerPx(p) {
  const v = _isf.varld;
  const kam = v.world.camera.three;
  const h = v.behallare.clientHeight || 1;
  if (kam.isOrthographicCamera) return (kam.top - kam.bottom) / kam.zoom / h;
  return 2 * Math.tan(kam.fov * Math.PI / 360) * Math.max(0.01, p.distanceTo(kam.position)) / h;
}

// Två axlar i planet: den första så vågrät som möjligt.
function issPlanAxlar(n) {
  const V = _isf.varld.THREE.Vector3;
  const upp = Math.abs(n.y) > 0.99 ? new V(0, 0, -1) : new V(0, 1, 0);
  const a = new V().crossVectors(upp, n).normalize();
  return [a, new V().crossVectors(n, a).normalize()];
}

// Lägger handtagen på plats. Körs före varje bild, eftersom storleken följer kameran.
// En lådas sida ligger ofta utanför bilden när man är nära krocken. Handtaget
// flyttas då in mot det man tittar på, så att det alltid går att ta i. Med n
// (sidans normal) flyttas det rakt ut från blickpunkten mot sidan.
function issSynligPunkt(p, n) {
  const v = _isf.varld;
  const T = v.THREE;
  const kam = v.world.camera.three;
  const b = v.behallare.clientWidth || 1, h = v.behallare.clientHeight || 1;
  const q = new T.Vector3();
  // Marginaler i bildpunkter: verktygen ligger nederst, kortet Krock uppe till
  // vänster och egenskaperna till höger.
  const kort = document.getElementById('isf-krock'), kb = kort?.offsetWidth || 0, kh = kort?.offsetHeight || 0;
  const panel = document.getElementById('isf-egenskaper')?.offsetWidth || 0;
  // En pil som pekar mot kameran blir lång på skärmen: spetsen ska också synas.
  const spets = new T.Vector3();
  const syns = x => fritt(x) && (!n || iBild(spets.copy(x).addScaledVector(n, issMeterPerPx(x) * ISS_PIL_PX)));
  const iBild = x => {
    q.copy(x).project(kam);
    return Math.abs(q.z) < 1 && Math.abs(q.x) < 0.98 && Math.abs(q.y) < 0.98;
  };
  const fritt = x => {
    q.copy(x).applyMatrix4(kam.matrixWorldInverse);
    if (q.z > -kam.near) return false;
    q.applyMatrix4(kam.projectionMatrix);
    const px = (q.x + 1) / 2 * b, py = (1 - q.y) / 2 * h;
    if (px < kb + 60 && py < kh + 60) return false;
    return px > 70 && px < b - 70 - panel && py > 60 && py < h - Math.min(170, h * 0.42);
  };
  if (syns(p)) return p;
  const { mitt, halv, vrid } = _iss.lada;
  // Blickpunkten, hållen inne i lådan.
  const d = v.world.camera.controls.getTarget(new T.Vector3()).sub(mitt);
  const fran = mitt.clone();
  for (const k of [0, 1, 2]) { const ax = issAxel(k, vrid), g = halv.getComponent(k) * 0.95; fran.addScaledVector(ax, Math.max(-g, Math.min(g, d.dot(ax)))); }
  if (!syns(fran)) return p;
  const till = n ? fran.clone().addScaledVector(n, p.clone().sub(fran).dot(n)) : p;
  if (n && syns(till)) return till;
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) { const t = (lo + hi) / 2; if (syns(new T.Vector3().lerpVectors(fran, till, t))) lo = t; else hi = t; }
  // Vridringen stannar på halva vägen, så att den inte hamnar på nedåtpilen.
  return fran.clone().lerp(till, n ? lo : lo * 0.5);
}

function issPlacera() {
  if (!_iss.grupp?.visible) return;
  const T = _isf.varld.THREE;
  const upp = new T.Vector3(0, 1, 0);
  const satt = (h, p, kvat) => { h.position.copy(p); h.quaternion.copy(kvat); h.scale.setScalar(issMeterPerPx(p) * ISS_PIL_PX); };
  if (_iss.lada) {
    const { mitt, halv, vrid } = _iss.lada;
    const kanter = _iss.grupp.getObjectByName('lada');
    kanter.position.copy(mitt);
    kanter.quaternion.setFromAxisAngle(upp, vrid);
    kanter.scale.copy(halv);
    for (const d of _iss.delar) {
      if (d.slag === 'sida') {
        const [axel, rikt] = ISS_SIDOR[d.index];
        const n = issAxel(axel, vrid).multiplyScalar(rikt);
        satt(d.h, _iss.drag?.del === d && _iss.drag.pos ? _iss.drag.pos : issSynligPunkt(mitt.clone().addScaledVector(n, halv.getComponent(axel)), n), new T.Quaternion().setFromUnitVectors(upp, n));
      } else {
        const horn = mitt.clone().addScaledVector(issAxel(0, vrid), halv.x).addScaledVector(issAxel(2, vrid), halv.z);
        horn.y -= halv.y;
        satt(d.h, issSynligPunkt(horn), new T.Quaternion());
      }
    }
    return;
  }
  _iss.plan.forEach((p, i) => {
    const [a, b] = issPlanAxlar(p.normal);
    const ram = _iss.grupp.getObjectByName(`plan${i}`);
    ram.position.copy(p.punkt);
    ram.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(a, b, p.normal));
    ram.scale.setScalar(p.radie);
    const [pil, b1, b2] = _iss.delar.slice(i * 3, i * 3 + 3);
    // Pilen pekar mot den sida som skärs bort.
    const ut = p.normal.clone().negate();
    satt(pil.h, p.punkt, new T.Quaternion().setFromUnitVectors(upp, ut));
    satt(b1.h, p.punkt, new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(new T.Vector3().crossVectors(ut, a), ut, a)));
    satt(b2.h, p.punkt, new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(new T.Vector3().crossVectors(ut, b), ut, b)));
  });
}

// ── Mus ───────────────────────────────────────────────────────────────────────
// Lyssnarna ligger i fångstfasen på behållaren, före kamerans egna, så att ett
// drag i ett handtag inte också snurrar vyn.

function issStrale(e) {
  const v = _isf.varld;
  const T = v.THREE;
  const r = v.behallare.getBoundingClientRect();
  const s = new T.Raycaster();
  s.setFromCamera(new T.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), v.world.camera.three);
  return s;
}

function issUnderMusen(e) {
  if (!_iss.grupp?.visible) return null;
  _iss.grupp.updateMatrixWorld(true);
  const traff = issStrale(e).intersectObjects(_iss.delar.map(d => d.traff), false)[0];
  return traff ? _iss.delar.find(d => d.traff === traff.object) : null;
}

function issMarkera(del) {
  if (_iss.over === del) return;
  const farg = (d, c) => d?.synlig.traverse(o => o.material?.color.setHex(c));
  farg(_iss.over, ISS_FARG);
  farg(del, ISS_FARG_OVER);
  _iss.over = del;
  _isf.varld.behallare.style.cursor = del ? 'grab' : '';
  _isf.varld.rita();
}

// Lådans vridning: hur långt musen är i sidled på skärmen, 0,3 grader per
// bildpunkt. Lika känsligt var handtaget än sitter.
function issSidled(strale, p) {
  const T = _isf.varld.THREE;
  const kam = _isf.varld.world.camera.three;
  const traff = strale.intersectPlane(new T.Plane().setFromNormalAndCoplanarPoint(kam.getWorldDirection(new T.Vector3()), p), new T.Vector3());
  if (!traff) return null;
  return traff.sub(p).dot(new T.Vector3(1, 0, 0).applyQuaternion(kam.quaternion)) / issMeterPerPx(p) * 0.3 * Math.PI / 180;
}

// Ses en vridning från kanten? 0 = nej, annars tecknet: åt vilket håll handtaget
// (som sitter åt hållet arm från axeln) rör sig på skärmen när vinkeln ökar.
function issFranKant(strale, axel, arm) {
  if (Math.abs(strale.direction.dot(axel)) >= 0.35) return 0;
  const langs = strale.direction.clone().cross(axel);
  return axel.clone().cross(arm).dot(langs) < 0 ? -1 : 1;
}

// Punkten på linjen p + t·n som ligger närmast musens stråle, som t.
function issLangs(strale, p, n) {
  const w = p.clone().sub(strale.origin);
  const b = n.dot(strale.direction), d = n.dot(w), e = strale.direction.dot(w);
  const namnare = 1 - b * b;
  return namnare < 1e-4 ? null : (b * e - d) / namnare;
}

// Musens vinkel kring axeln genom p. Ses vridningen från kanten (bågen är nästan
// ett streck) räknas den i stället ur hur långt musen rört sig längs strecket,
// annars far planet iväg för en liten rörelse.
function issVinkel(strale, p, axel, kant) {
  const T = _isf.varld.THREE;
  if (kant) {
    const kam = _isf.varld.world.camera.three;
    const fram = kam.getWorldDirection(new T.Vector3());
    const langs = fram.clone().cross(axel).normalize().multiplyScalar(kant);
    const traff = strale.intersectPlane(new T.Plane().setFromNormalAndCoplanarPoint(fram, p), new T.Vector3());
    return traff ? traff.sub(p).dot(langs) / (issMeterPerPx(p) * ISS_PIL_PX * 1.5) : null;
  }
  const traff = strale.intersectPlane(new T.Plane().setFromNormalAndCoplanarPoint(axel, p), new T.Vector3());
  if (!traff) return null;
  const [a, b] = issPlanAxlar(axel);
  const d = traff.sub(p);
  return Math.atan2(d.dot(b), d.dot(a));
}

function issKopplaMus(behallare) {
  behallare.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !issAktivt()) return;
    const del = issUnderMusen(e);
    if (!del) return;
    e.stopPropagation();
    e.preventDefault();
    issMarkera(del);
    const ray = issStrale(e).ray;
    const T = _isf.varld.THREE;
    const drag = { del, id: e.pointerId };
    if (del.slag === 'sida') {
      const [axel, rikt] = ISS_SIDOR[del.index];
      const { mitt, halv, vrid } = _iss.lada;
      const n = issAxel(axel, vrid).multiplyScalar(rikt);
      Object.assign(drag, { axel, n, p: del.h.position.clone(), mitt: mitt.clone(), halv: halv.getComponent(axel) });
      // Så långt innanför sidan sitter handtaget (0 när sidan syns i bilden).
      drag.inne = Math.max(0, halv.getComponent(axel) - del.h.position.clone().sub(mitt).dot(n));
      drag.minst = 4 * issMeterPerPx(drag.p);
      drag.t0 = issLangs(ray, drag.p, n);
    } else if (del.slag === 'flytta') {
      const p = _iss.plan[del.index];
      Object.assign(drag, { n: p.normal.clone(), p: p.punkt.clone() });
      drag.t0 = issLangs(ray, drag.p, drag.n);
    } else if (del.slag === 'vrid') {
      Object.assign(drag, { axel: new T.Vector3(0, 1, 0), vrid: _iss.lada.vrid, p: del.h.position.clone() });
      drag.sidled = true;
      drag.v0 = issSidled(ray, drag.p);
    } else {
      const p = _iss.plan[del.index >> 1];
      Object.assign(drag, { axel: issPlanAxlar(p.normal)[del.index & 1], n: p.normal.clone(), p: p.punkt.clone() });
      drag.kant = issFranKant(ray, drag.axel, drag.n.clone().negate());
      drag.v0 = issVinkel(ray, drag.p, drag.axel, drag.kant);
    }
    if (del.slag !== 'sida' && del.slag !== 'vrid') _iss.valt = del.slag === 'luta' ? del.index >> 1 : del.index;
    if ((drag.t0 ?? drag.v0) == null) return;
    _iss.drag = drag;
    _isf.varld.world.camera.controls.enabled = false;
    behallare.setPointerCapture(e.pointerId);
    behallare.style.cursor = 'grabbing';
  }, true);

  behallare.addEventListener('pointermove', e => {
    if (!_iss.drag) { if (!e.buttons && issAktivt()) issMarkera(issUnderMusen(e)); return; }
    e.stopPropagation();
    issDra(issStrale(e).ray, e.shiftKey);
  }, true);

  const slapp = e => {
    if (!_iss.drag) return;
    e.stopPropagation();
    _iss.drag = null;
    _isf.snittRort = true;
    if (_isf.varld) _isf.varld.world.camera.controls.enabled = true;
    if (behallare.hasPointerCapture(e.pointerId)) behallare.releasePointerCapture(e.pointerId);
    behallare.style.cursor = '';
    issVisaMatt('');
    _isf.varld?.fm.core.update(true);
    isfRitaVerktyg();
  };
  behallare.addEventListener('pointerup', slapp, true);
  behallare.addEventListener('pointercancel', slapp, true);
}

// Med Skift går flytten i hela decimeter och vridningen i steg om 15 grader.
function issDra(ray, steg) {
  const d = _iss.drag;
  const T = _isf.varld.THREE;
  const m = x => `${x.toFixed(2).replace('.', ',')} m`;
  if (d.t0 != null) {
    const t = issLangs(ray, d.p, d.n);
    if (t == null) return;
    let flytt = t - d.t0;
    if (steg) flytt = Math.round(flytt * 10) / 10;
    if (d.del.slag === 'sida') {
      // Handtaget följer musen. Dras det inåt börjar sidan där handtaget sitter.
      d.pos = d.p.clone().addScaledVector(d.n, flytt);
      if (d.inne > 0.01 && flytt < -d.minst) flytt -= d.inne;
      const halv = Math.max(ISS_MINST_M, d.halv + flytt / 2);
      _iss.lada.halv.setComponent(d.axel, halv);
      _iss.lada.mitt.copy(d.mitt).addScaledVector(d.n, halv - d.halv);
      issVisaMatt(m(halv * 2));
    } else {
      _iss.plan[d.del.index].punkt.copy(d.p).addScaledVector(d.n, flytt);
      issVisaMatt(m(Math.abs(flytt)));
    }
  } else {
    const vinkel = d.sidled ? issSidled(ray, d.p) : issVinkel(ray, d.p, d.axel, d.kant);
    if (vinkel == null) return;
    let vrid = vinkel - d.v0;
    vrid = Math.atan2(Math.sin(vrid), Math.cos(vrid));
    if (steg) vrid = Math.round(vrid / (Math.PI / 12)) * (Math.PI / 12);
    if (d.del.slag === 'vrid') _iss.lada.vrid = d.vrid + vrid;
    else _iss.plan[d.del.index >> 1].normal.copy(d.n).applyAxisAngle(d.axel, vrid).normalize();
    issVisaMatt(`${Math.round(vrid * 180 / Math.PI)}°`);
  }
  issUppdateraPlan();
  _isf.varld.rita();
}

// Måttet medan man drar.
function issVisaMatt(text) {
  const el = document.getElementById('isf-matt');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}
