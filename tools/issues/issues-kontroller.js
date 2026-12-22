// issues-kontroller.js — modellens kontroller, upplagda som i Autodesks visare i
// Model Coordination: verktygsraden nere i mitten, vykuben uppe till höger,
// högerklicksmenyn på ett element, och "Stor vy" med ärendelistan till vänster.

const _isko = {
  kub:    null,      // vykubens element
  meny:   null,      // 'snitt' | 'modeller' | null
  hoger:  null,      // högerklicksmenyns element
  stor:   false,     // stor vy
};

// ── Ikoner ────────────────────────────────────────────────────────────────────

const ISKO_IKON = {
  hem:     '<path d="M3 11.5 12 4l9 7.5M5.5 10v9.5h13V10M10 19.5v-5h4v5"/>',
  passa:   '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><circle cx="12" cy="12" r="3"/>',
  snitt:   '<path d="M12 3 4 7v10l8 4 8-4V7zM4 7l8 4 8-4M12 11v10"/><path d="M2 14.5 22 9.5" stroke-dasharray="2.5 2"/>',
  mat:     '<path d="m3 16.5 13.5-13.5 4.5 4.5L7.5 21zM7 12.5l2 2M10 9.5l2.5 2.5M13 6.5l2 2"/>',
  modeller:'<path d="m12 3 9 5-9 5-9-5zM3 12.5l9 5 9-5M3 16.5l9 5 9-5"/>',
  info:    '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M8 9h8M8 12.5h8M8 16h5"/>',
  visa:    '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  stor:    '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  liten:   '<path d="M20 10h-6V4M4 14h6v6M14 10l7-7M10 14l-7 7"/>',
};

function iskoIkon(namn) {
  return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ISKO_IKON[namn]}</svg>`;
}

// ── Verktygsraden ─────────────────────────────────────────────────────────────

function isfRitaVerktyg() {
  const ruta = document.getElementById('isf-verktyg');
  if (!ruta) return;
  if (!isfHarModell()) { ruta.innerHTML = ''; return; }
  const knapp = (ikon, pa, klick, titel, extra = '') => `
    <button onclick="${klick}" title="${titel}" aria-label="${titel}" aria-pressed="${!!pa}"
            class="relative w-10 h-10 flex items-center justify-center rounded ${pa ? 'text-ads-blue bg-ads-blue/10' : 'text-ads-text hover:bg-ads-gray'}">${iskoIkon(ikon)}${extra}</button>`;
  const prick = ilmHarUppdateringar(_isf.projektId)
    ? '<span class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-red-600" title="Det finns nyare IFC-versioner"></span>' : '';
  const dolt = _isf.isolerade || _isf.doldaElement.size || _isf.dolda.size;
  const streck = '<span class="w-px my-2 bg-ads-border"></span>';
  ruta.innerHTML = `
    ${iskoHjalpHtml()}
    <div class="relative mx-auto w-max flex items-stretch gap-0.5 px-1 border border-ads-border rounded-lg shadow-lg bg-white">
      ${knapp('hem', false, 'isfHem()', _isv.aktiv ? 'Ärendets vy' : 'Hela modellen')}
      ${knapp('passa', false, 'isfPassa()', 'Visa hela modellen, eller det markerade elementet')}
      ${streck}
      ${knapp('snitt', _isko.meny === 'snitt' || issAktivt(), "iskoMeny('snitt')", 'Snitt')}
      ${knapp('mat', _isf.mat, 'isfMat()', _isf.mat ? 'Sluta mäta' : 'Mät avstånd')}
      ${streck}
      ${knapp('modeller', _isko.meny === 'modeller', "iskoMeny('modeller')", 'Modeller', prick)}
      ${knapp('info', _isf.egenskaper, 'isfVaxlaEgenskaper()', 'Egenskaper')}
      ${dolt ? knapp('visa', false, 'isfVisaAlltDolt()', 'Visa alla dolda objekt') : ''}
      ${streck}
      ${knapp(_isko.stor ? 'liten' : 'stor', _isko.stor, 'iskoVaxlaStor()', _isko.stor ? 'Tillbaka till listan (Esc)' : 'Stor vy')}
      ${_isko.meny === 'snitt' ? iskoSnittMenyHtml() : ''}
      ${_isko.meny === 'modeller' ? isfModellMenyHtml() : ''}
    </div>`;
}

// Raden ovanför verktygen när ett verktyg är igång.
function iskoHjalpHtml() {
  const ram = inne => `<div class="mb-1.5 mx-auto w-max flex items-center gap-2 text-[11px] text-ads-muted bg-white/95 border border-ads-border rounded shadow px-2.5 py-1">${inne}</div>`;
  const lank = (klick, text, titel = '') => `<button onclick="${klick}" title="${titel}" class="text-ads-blue hover:underline whitespace-nowrap">${text}</button>`;
  if (_isf.mat) return ram(`Dubbelklicka på två punkter. Delete tar bort mätningen under musen. ${lank('isfRensaMatningar()', 'Rensa alla')}`);
  if (_iss.fran) return ram(`Klicka på en yta för att lägga snittet där. ${lank('iskoSnittFranYta(false)', 'Avbryt')}`);
  if (!issAktivt()) return '';
  return ram(`
    <span class="text-ads-text">${_iss.lada ? 'Snittlåda' : _iss.plan.length > 1 ? `${_iss.plan.length} snittplan` : 'Snittplan'}</span>
    <span title="Håll ner Skift för jämna steg">Dra i pilarna</span>
    ${_iss.lada ? '' : lank('issVand()', 'Vänd', 'Visa andra sidan av snittet')}
    ${_iss.plan.length > 1 ? lank('issTaBortPlan()', 'Ta bort planet', 'Tar bort planet du senast drog i') : ''}
    ${_isf.snittArende && _isf.snittRort ? lank('isfAterstallSnitt()', 'Ärendets snitt', 'Tillbaka till snittet som ärendet öppnades med') : ''}
    ${lank(`issVisaHandtag(${!_iss.handtag}); isfRitaVerktyg()`, _iss.handtag ? 'Dölj pilarna' : 'Visa pilarna')}
    ${lank('isfTaBortSnitt()', 'Ta bort snittet')}`);
}

function iskoMeny(namn) {
  _isko.meny = _isko.meny === namn ? null : namn;
  isfRitaVerktyg();
}

function iskoSnittMenyHtml() {
  const rad = (klick, titel, text) => `
    <button onclick="iskoMeny('snitt'); ${klick}" class="block w-full text-left px-3 py-1.5 hover:bg-ads-gray">${titel}
      <span class="block text-[10px] text-ads-muted">${text}</span></button>`;
  return `
    <div class="absolute bottom-full left-16 mb-2 w-64 bg-white border border-ads-border rounded shadow-lg py-1 text-xs">
      ${rad("isfSnitt('lada')", 'Snittlåda', _isf.vald ? 'Runt det markerade elementet.' : _iskv.krock?.par.length ? 'Runt ärendets element.' : 'Runt det du ser.')}
      ${rad("isfSnitt('y')", 'Vågrätt plan', 'Som en planritning.')}
      ${rad("isfSnitt('x')", 'Lodrätt plan, öst–väst', 'Skär tvärs över X-axeln.')}
      ${rad("isfSnitt('z')", 'Lodrätt plan, nord–syd', 'Skär tvärs över Y-axeln.')}
      ${rad('iskoSnittFranYta(true)', 'Plan från en yta', 'Klicka på en vägg, ett bjälklag eller ett rör.')}
      ${issAktivt() ? `<div class="border-t border-ads-border my-1"></div>${rad('isfTaBortSnitt()', 'Ta bort snittet', 'Visa hela modellen igen.')}` : ''}
    </div>`;
}

function iskoSnittFranYta(pa) {
  _iss.fran = pa || null;
  _isf.varld.behallare.style.cursor = pa ? 'crosshair' : '';
  isfRitaVerktyg();
}

// ── Vykuben ───────────────────────────────────────────────────────────────────
// En kub i CSS 3D som följer kameran. Varje sida har nio fält: mitten vänder mot
// sidan, kanterna och hörnen ger vyerna däremellan, som i Autodesks ViewCube.
// Visarens axlar: X = öster, Y = upp, Z = söder.

const ISKO_SIDOR = [
  { namn: 'FRAM',    n: [0, 0, 1],  h: [1, 0, 0],  u: [0, 1, 0],  css: 'translateZ(30px)' },
  { namn: 'BAK',     n: [0, 0, -1], h: [-1, 0, 0], u: [0, 1, 0],  css: 'rotateY(180deg) translateZ(30px)' },
  { namn: 'HÖGER',   n: [1, 0, 0],  h: [0, 0, -1], u: [0, 1, 0],  css: 'rotateY(90deg) translateZ(30px)' },
  { namn: 'VÄNSTER', n: [-1, 0, 0], h: [0, 0, 1],  u: [0, 1, 0],  css: 'rotateY(-90deg) translateZ(30px)' },
  { namn: 'TOPP',    n: [0, 1, 0],  h: [1, 0, 0],  u: [0, 0, -1], css: 'rotateX(90deg) translateZ(30px)' },
  { namn: 'UNDER',   n: [0, -1, 0], h: [1, 0, 0],  u: [0, 0, 1],  css: 'rotateX(-90deg) translateZ(30px)' },
];

function iskoSkapaKub(ruta) {
  ruta.innerHTML = `
    <style>
      #isf-kub { width: 84px; height: 84px; perspective: 320px; display: flex; align-items: center; justify-content: center; user-select: none; }
      #isf-kub .kub { width: 60px; height: 60px; position: relative; transform-style: preserve-3d; }
      #isf-kub .sida { position: absolute; inset: 0; display: grid; grid-template: 14px 1fr 14px / 14px 1fr 14px; background: rgba(255,255,255,.93); border: 1px solid #b8c0c8; backface-visibility: hidden; }
      #isf-kub .sida span { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 600; color: #4b5563; pointer-events: none; }
      #isf-kub button:hover { background: rgba(6,150,215,.35); }
    </style>
    <div class="kub">${ISKO_SIDOR.map((s, i) => `
      <div class="sida" style="transform: ${s.css}">
        ${[1, 0, -1].map(u => [-1, 0, 1].map(h => `<button data-kub="${i},${h},${u}" tabindex="-1" aria-label="${s.namn}"></button>`).join('')).join('')}
        <span>${s.namn}</span>
      </div>`).join('')}</div>`;
  ruta.addEventListener('click', e => {
    const d = e.target.closest('[data-kub]')?.dataset.kub.split(',').map(Number);
    if (!d) return;
    const s = ISKO_SIDOR[d[0]];
    isfVandTill([0, 1, 2].map(k => s.n[k] + s.h[k] * d[1] + s.u[k] * d[2]));
  });
  _isko.kub = ruta.querySelector('.kub');
}

// Vrider kuben efter kameran. CSS har Y nedåt, så rotationen speglas.
function iskoVridKub() {
  const v = _isf.varld;
  if (!_isko.kub || !v) return;
  const e = v.world.camera.three.matrixWorldInverse.elements;
  const t = x => (Math.abs(x) < 1e-6 ? 0 : x).toFixed(5);
  const css = `matrix3d(${t(e[0])},${t(-e[1])},${t(e[2])},0,${t(-e[4])},${t(e[5])},${t(-e[6])},0,${t(e[8])},${t(-e[9])},${t(e[10])},0,0,0,0,1)`;
  if (_isko.kub.dataset.css === css) return;
  _isko.kub.dataset.css = css;
  _isko.kub.style.transform = css;
}

// Vänder kameran så att den tittar från riktningen, kring samma mittpunkt.
async function isfVandTill(riktning) {
  const v = _isf.varld;
  if (!v) return;
  const T = v.THREE;
  const c = v.world.camera.controls;
  const r = new T.Vector3(...riktning).normalize();
  // Rakt uppifrån: norr uppåt i bilden.
  if (Math.abs(r.x) < 1e-6 && Math.abs(r.z) < 1e-6) r.z = 1e-4;
  const mal = c.getTarget(new T.Vector3());
  const oga = mal.clone().addScaledVector(r, c.getPosition(new T.Vector3()).distanceTo(mal));
  await c.setLookAt(oga.x, oga.y, oga.z, mal.x, mal.y, mal.z, true);
}

// ── Högerklick ────────────────────────────────────────────────────────────────

async function iskoHogerklick(e) {
  iskoStangHoger();
  if (!isfHarModell()) return;
  const traff = await isfTraff();
  if (traff) await isfMarkera({ modelId: traff.modelId, localId: traff.localId });
  const vald = _isf.vald;
  const poster = [
    vald && ['Visa egenskaper', () => { if (!_isf.egenskaper) isfVaxlaEgenskaper(); }],
    vald && ['Fokusera', () => isfPassa()],
    traff && ['Sätt vridpunkt här', () => isfVridpunkt(traff.punkt)],
    vald && null,
    vald && ['Isolera', () => isfIsolera()],
    vald && ['Dölj', () => isfDoljValt()],
    ['Visa alla objekt', () => isfVisaAlltDolt()],
    null,
    ['Snittlåda', () => isfSnitt('lada')],
    traff?.normal && ['Snittplan på ytan', () => isfSnittYta(traff)],
    issAktivt() && ['Ta bort snittet', () => isfTaBortSnitt()],
    vald && null,
    vald && ['Avmarkera', () => isfMarkera(null)],
  ].filter(p => p !== undefined && p !== false);
  const m = document.createElement('div');
  m.className = 'fixed z-[70] w-48 bg-white border border-ads-border rounded shadow-xl py-1 text-xs';
  for (const p of poster) {
    if (!p) { if (m.lastChild && m.lastChild.tagName !== 'HR') m.append(Object.assign(document.createElement('hr'), { className: 'my-1 border-ads-border' })); continue; }
    const b = Object.assign(document.createElement('button'), { className: 'block w-full text-left px-3 py-1.5 hover:bg-ads-gray', textContent: p[0] });
    b.addEventListener('click', () => { iskoStangHoger(); p[1](); });
    m.append(b);
  }
  document.body.append(m);
  m.style.left = `${Math.min(e.clientX, innerWidth - m.offsetWidth - 8)}px`;
  m.style.top = `${Math.min(e.clientY, innerHeight - m.offsetHeight - 8)}px`;
  _isko.hoger = m;
}

function iskoStangHoger() {
  _isko.hoger?.remove();
  _isko.hoger = null;
}

document.addEventListener('pointerdown', e => { if (_isko.hoger && !_isko.hoger.contains(e.target)) iskoStangHoger(); }, true);

// ── Stor vy ───────────────────────────────────────────────────────────────────
// Modellen fyller fönstret, med ärendena som en smal lista till vänster, som i
// Model Coordination. Det är samma modellruta (_isv.ruta), flyttad hit och
// tillbaka, så inget laddas om.

function iskoVaxlaStor() {
  _isko.stor = !_isko.stor;
  _isko.meny = null;
  if (!_isko.stor) document.getElementById('isko-stor')?.remove();
  isvFastsatt();
}

// Rutan som modellen ska ligga i, eller null när den stora vyn är stängd.
function iskoStorPlats() {
  if (!_isko.stor) return null;
  let el = document.getElementById('isko-stor');
  if (!el) {
    el = document.createElement('div');
    el.id = 'isko-stor';
    el.className = 'fixed inset-0 z-40 bg-white flex text-ads-text';
    el.innerHTML = `
      <div class="w-80 shrink-0 border-r border-ads-border flex flex-col min-h-0">
        <div class="shrink-0 px-3 h-10 flex items-center gap-2 border-b border-ads-border">
          <span class="text-sm font-semibold">Ärenden</span><span id="isko-antal" class="text-xs text-ads-muted"></span><span class="flex-1"></span>
          <button onclick="iskoVaxlaStor()" class="text-xs text-ads-blue hover:underline">Tillbaka</button>
        </div>
        <div id="isko-lista" class="flex-1 min-h-0 overflow-y-auto"></div>
        <div id="isko-detalj" class="shrink-0 max-h-[45%] overflow-y-auto border-t border-ads-border"></div>
      </div>
      <div id="isko-modell" class="flex-1 min-w-0"></div>`;
    document.body.append(el);
    el.querySelector('#isko-lista').addEventListener('click', e => {
      const id = e.target.closest('[data-arende]')?.dataset.arende;
      if (id) isvVisa(isvArenden().find(a => a.id === id));
    });
  }
  return el.querySelector('#isko-modell');
}

// Listan till vänster: samma ärenden, i samma ordning, som i tabellen under.
function iskoRitaLista() {
  const lista = document.getElementById('isko-lista');
  if (!lista) return;
  const perId = new Map(isvArenden().map(a => [a.id, a]));
  const arenden = [...document.querySelectorAll('tr[data-isv]')].map(tr => perId.get(tr.dataset.isv)).filter(Boolean);
  const html = arenden.map(a => {
    const aktiv = a.id === _isv.aktiv?.id, lage = isvRadLage(a.id);
    return `
      <button data-arende="${vkEsc(a.id)}" class="w-full text-left px-3 py-2 border-b border-ads-border/60 flex gap-2 ${aktiv ? 'bg-ads-blue/10' : 'hover:bg-ads-gray'} ${lage && lage !== 'borta' && !aktiv ? 'opacity-50' : ''}"
              style="${aktiv ? 'box-shadow: inset 3px 0 0 #0696D7' : ''}">
        <span class="shrink-0 mt-1 w-2.5 h-2.5 rounded-full" style="background:${IS_STATUS[a.status]?.farg || '#999'}" title="${vkEsc(isStatusLabel(a.status))}"></span>
        <span class="min-w-0"><span class="block text-xs"><span class="font-mono text-ads-muted">#${vkEsc(a.nr)}</span> <span class="font-medium">${vkEsc(a.rubrik)}</span></span>
          <span class="block text-[11px] text-ads-muted truncate">${vkEsc([isStatusLabel(a.status), a.tilldelad].filter(Boolean).join(' · '))}</span>
          ${lage ? `<span class="block text-[10px] italic text-ads-muted">${ISV_RADLAGE[lage]}</span>` : ''}</span>
      </button>`;
  }).join('') || '<p class="p-4 text-xs text-ads-muted">Inga ärenden i listan.</p>';
  // Byts bara när något ändrats, så att ett klick aldrig tappas och listan inte hoppar.
  if (lista.dataset.html !== html) { lista.innerHTML = html; lista.dataset.html = html; }
  document.getElementById('isko-antal').textContent = arenden.length;
  if (lista.dataset.aktiv !== (_isv.aktiv?.id || '')) {
    lista.dataset.aktiv = _isv.aktiv?.id || '';
    [...lista.children].find(b => b.dataset.arende === _isv.aktiv?.id)?.scrollIntoView({ block: 'nearest' });
  }
  iskoRitaDetalj();
}

function iskoRitaDetalj() {
  const ruta = document.getElementById('isko-detalj');
  if (!ruta) return;
  const a = _isv.aktiv;
  if (!a) { ruta.innerHTML = ''; return; }
  const d = _isv.detaljer.get(a.id);
  if (!d) { isvLasDetaljer(a); return; }
  ruta.innerHTML = d.laddar ? '<p class="p-3 text-xs text-ads-muted">Läser ärendet…</p>' : d.fel ? `<p class="p-3 text-xs text-red-700">${vkEsc(d.fel)}</p>` : `
    <div class="p-3 text-xs space-y-2">
      ${d.bild ? `<img src="${d.bild}" alt="Ärendets bild" onclick="isvVisaBild('${vkEsc(a.id)}')" class="w-full max-h-40 object-contain bg-ads-gray border border-ads-border rounded cursor-zoom-in" />` : ''}
      ${d.beskrivning ? `<div class="whitespace-pre-wrap break-words">${vkEsc(d.beskrivning)}</div>` : ''}
      ${d.kommentarer.map(k => `<div class="border-t border-ads-border/60 pt-1.5"><div class="text-[11px] text-ads-muted">${vkEsc(k.av)} · ${vkEsc(k.tid)}</div><div class="whitespace-pre-wrap break-words">${vkEsc(k.text)}</div></div>`).join('') || '<div class="text-ads-muted italic">Inga kommentarer.</div>'}
    </div>`;
}

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !_isf.varld || _is.dialog || ilmArOppen()) return;
  if (_isko.hoger) return iskoStangHoger();
  if (_iss.fran) return iskoSnittFranYta(false);
  if (_isko.meny) return iskoMeny(_isko.meny);
  if (_isf.mat) return void isfMat();
  if (_isf.vald) return void isfMarkera(null);
  if (_isko.stor) iskoVaxlaStor();
});
