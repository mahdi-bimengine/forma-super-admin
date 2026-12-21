// samordning.js — fliken Samordning: veckoplanering av samordningsmöten per block.
//
// Planen är ett veckorutnät. Raderna är projektets mötestider (går att ändra i
// Inställningar, även flera parallella tider samma dag), kolumnerna är veckor.
// Varje möte är ett kort i blockets färg som dras mellan tider. Under rutnätet
// visas leveranserna per block, så att man ser vad som är på väg. Två remsor
// längst ned: "Utanför mötestid" (områden som körs vid sidan av, med vald vecka)
// och "Ej schemalagt" (hyllan).
//
// Planen ligger i en JSON-fil i projektet (samordning-fil.js) så att alla med
// åtkomst till mappen kan ändra den. Inget kunddata finns i koden: block,
// mötestider och leveranser kommer från filen.
//
// State: _so.plan (det som sparas), _so.fil (var filen ligger och vilken version
// som är inläst), _so.valt (markerat kort), _so.angra (ögonblicksbilder),
// _so.vy ('plan' eller 'installningar').

const SO_UTANFOR = 'utanfor';
const SO_STATUS  = ['Förslag', 'Bokat', 'Genomfört'];
const SO_DAGAR   = ['', 'Mån', 'Tis', 'Ons', 'Tor', 'Fre'];

let _so = null;

function soReset() {
  _so = {
    laddad: false, laddar: false, fel: null,
    plan: null, fil: { itemId: null, versionId: null, andrad: null, andradAv: null, mapp: null }, dubletter: 0,
    osparat: false, sparar: false, konflikt: null, mappval: null,
    valt: null, markeratBlock: null, angra: [], vy: 'plan',
  };
}
soReset();

// ── Datum ─────────────────────────────────────────────────────────────────────
// Datum är 'YYYY-MM-DD' och räknas i UTC, så att sommartid inte flyttar dagar.

const soPad    = n => String(n).padStart(2, '0');
const soTillD  = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const soFranD  = d => `${d.getUTCFullYear()}-${soPad(d.getUTCMonth() + 1)}-${soPad(d.getUTCDate())}`;
const soDagar  = (s, n) => { const d = soTillD(s); d.setUTCDate(d.getUTCDate() + n); return soFranD(d); };
const soMandag = s => soDagar(s, -((soTillD(s).getUTCDay() + 6) % 7));
const soDm     = s => { const [, m, d] = s.split('-').map(Number); return `${d}/${m}`; };
function soVecka(s) {
  const d = soTillD(s);
  d.setUTCDate(d.getUTCDate() + 3 - (d.getUTCDay() + 6) % 7);
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - jan4) / 864e5 - 3 + (jan4.getUTCDay() + 6) % 7) / 7);
}
function soIdag() {
  const n = new Date();
  return `${n.getFullYear()}-${soPad(n.getMonth() + 1)}-${soPad(n.getDate())}`;
}

// ── Planen ────────────────────────────────────────────────────────────────────

function soTid(id)   { return _so.plan.mottider.find(t => t.id === id) || null; }
function soBlock(id) { return _so.plan.block.find(b => b.id === id) || null; }

// Kortets datum: mötestidens dag i veckan, eller fredag för utanför mötestid.
function soKortDatum(k) {
  return soKortDatumI(_so.plan, k);
}

function soTidText(t) {
  if (!t) return '';
  return t.start || t.slut ? `${t.start || '?'}–${t.slut || '?'}` : '';
}

// Veckorna som visas: inställt intervall, annars från första kortet (eller
// den här veckan) till sista kortet eller leveransen.
function soVeckor() {
  const p = _so.plan, idag = soMandag(soIdag());
  const alla = [
    ...p.kort.filter(k => k.vecka).map(k => k.vecka),
    ...p.leveranser.filter(l => l.datum && l.datum >= idag).map(l => soMandag(l.datum)),
    idag,
  ];
  let fran = p.veckor?.fran ? soMandag(p.veckor.fran) : alla.reduce((a, b) => a < b ? a : b);
  let till = p.veckor?.till ? soMandag(p.veckor.till) : alla.reduce((a, b) => a > b ? a : b);
  if (till < fran) till = fran;
  const ut = [];
  for (let v = fran; v <= till && ut.length < 104; v = soDagar(v, 7)) ut.push(v);
  return ut;
}

// Varje möte går igenom alla discipliner, så namnet är bara blocken.
function soAutoNamn(block) {
  if (!block.length) return '';
  const namn = block.map(id => soBlock(id)?.namn || id);
  return namn.length === 1 ? namn[0] : `${namn.slice(0, -1).join(', ')} & ${namn.at(-1)}`;
}

// Text på kortet: kortets namn, och innehållet på raden under om det finns.
function soEtikett(k) {
  const namn = (k.namn || soAutoNamn(k.block) || '(inget block)').replace(/ \/ /g, ' /\n');
  return k.innehall ? `${namn}\n${k.innehall}` : namn;
}

// Färg: blockets, grå när flera block delar mötet.
function soFarg(k) {
  if (k.block.length === 1) {
    const b = soBlock(k.block[0]);
    if (b) return { text: b.text, fyll: b.fyll };
  }
  return k.block.length ? { text: '#404040', fyll: '#E7E6E6' } : { text: '#808080', fyll: '#F7F7F7' };
}

function soNyttId(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ── Ändringar ─────────────────────────────────────────────────────────────────

function soSnap() {
  _so.angra.push(JSON.stringify(_so.plan));
  if (_so.angra.length > 100) _so.angra.shift();
}

function soAndrat() {
  _so.osparat = true;
  soRitaVerktyg();
  soRitaLogg();
}

function soAngra() {
  if (!_so.angra.length) return vkToast('Inget att ångra.', 'red');
  _so.plan = JSON.parse(_so.angra.pop());
  if (_so.valt && !_so.plan.kort.some(k => k.id === _so.valt)) _so.valt = null;
  _so.osparat = true;
  renderSamordning();
}

// ── Fliken ────────────────────────────────────────────────────────────────────

function soOppnaFlik() {
  renderSamordning();
  if (!_so.laddad && !_so.laddar) soLas();
}

function soEsc(s) { return vkEsc(s ?? ''); }

function renderSamordning() {
  soStil();
  const main = document.getElementById('main-content');
  if (!_so.laddad) {
    main.innerHTML = `<div id="so-root" class="p-8">${soStartHtml()}</div>`;
    return;
  }
  main.innerHTML = `
    <div id="so-root" class="flex flex-col" style="height:calc(100vh - 3rem)">
      <div id="so-verktyg"></div>
      <div id="so-mapp"></div>
      ${_so.vy === 'installningar' ? `<div class="flex-1 overflow-auto">${soInstallningarHtml()}</div>` : `
      <div class="flex flex-1 min-h-0">
        <div class="flex-1 flex flex-col min-w-0">
          <div id="so-rutnat-ram" class="flex-1 min-h-0 overflow-auto bg-white border-r border-ads-border"></div>
          <div id="so-remsor"></div>
        </div>
        <aside class="w-80 shrink-0 overflow-auto bg-ads-gray p-3 space-y-3">
          <div id="so-logg"></div>
          <div id="so-redigera"></div>
          <div id="so-lev"></div>
        </aside>
      </div>`}
      <div id="so-lista"></div>
    </div>`;
  soRitaVerktyg();
  soRitaMappval();
  if (_so.vy === 'plan') {
    soRitaPlan();
    soRitaRedigera();
    soRitaLogg();
  }
  soRitaVeckolista();
}

function soStartHtml() {
  if (_so.laddar || (!_so.laddad && !_so.fel && !_so.tom)) {
    return `<p class="text-sm text-ads-muted">Letar efter samordningsplanen i projektet…</p>`;
  }
  if (_so.fel) {
    return `
      <p class="text-sm text-red-600 mb-2">Samordningsplanen gick inte att läsa: ${soEsc(_so.fel)}</p>
      <button onclick="soLas()" class="text-sm text-ads-blue hover:underline">Försök igen</button>`;
  }
  return `
    <div class="max-w-xl bg-white border border-ads-border rounded p-6">
      <h2 class="text-base font-semibold text-ads-text mb-1">Samordning</h2>
      <p class="text-sm text-ads-muted mb-4">
        Projektet har ingen samordningsplan än. Börja med en tom plan eller importera en
        befintlig samordningsplan från Excel. Planen sparas som ${SO_FIL} i en mapp du väljer,
        och alla med åtkomst till mappen kan sedan öppna och ändra den här.</p>
      <p class="text-sm text-ads-muted mb-4">
        Finns planen redan i projektet men hittas inte? Välj Öppna befintlig plan och peka ut filen.
        ${_so.sokfel ? `(Sökningen gick inte att göra i ${_so.sokfel} av projektets toppmappar, troligen för att du saknar läsrätt i dem.)` : ''}</p>
      <div class="flex flex-wrap gap-2">
        <button onclick="soFilval()" class="text-sm rounded px-3 py-1.5 bg-ads-blue text-white hover:bg-ads-blue-dark">Öppna befintlig plan…</button>
        <button onclick="soNyPlan()" class="text-sm rounded px-3 py-1.5 border border-ads-border bg-white hover:bg-ads-gray">Ny tom plan</button>
        <button onclick="soValjExcel()" class="text-sm rounded px-3 py-1.5 border border-ads-border bg-white hover:bg-ads-gray">Importera från Excel…</button>
        <button onclick="soLas()" class="text-sm rounded px-3 py-1.5 text-ads-blue hover:underline">Sök igen</button>
      </div>
      <div id="so-mapp"></div>
    </div>`;
}

// Stilar som Tailwind inte täcker: rutnätet med klibbiga rubriker och korten.
function soStil() {
  if (document.getElementById('so-stil')) return;
  const s = document.createElement('style');
  s.id = 'so-stil';
  s.textContent = `
    .so-g{display:grid;width:max-content;font-size:12px}
    .so-c{border-right:1px solid #eee;border-bottom:1px solid #eee;padding:3px;min-width:0}
    .so-lab{position:sticky;left:0;z-index:2;background:#fafaf9;font-weight:600;border-right:1px solid #e0e0e0;padding:4px 6px}
    .so-lab small{display:block;font-weight:400;color:#757575;font-size:11px}
    .so-wk{position:sticky;top:0;z-index:3;background:#2D2926;color:#fff;text-align:center;font-weight:600;padding:4px 0}
    .so-wk.idag{background:#c00000}
    .so-horn{position:sticky;top:0;left:0;z-index:4;background:#2D2926;color:#fff;font-weight:600;padding:4px 6px}
    .so-sek{grid-column:1/-1;background:#595959;color:#fff;font-weight:600;padding:3px 6px;font-size:11px;letter-spacing:.03em}
    .so-mon{text-align:center;font-size:11px;color:#757575}
    .so-mon.idag{color:#c00000;font-weight:600;background:#f4cccc}
    .so-txt{text-align:center;font-size:11px;cursor:text;min-height:20px}
    .so-txt:hover{background:#f5f5f5}
    .so-slot{min-height:62px;display:flex;flex-direction:column;gap:2px}
    .so-slot.past{background:#fafafa}
    .so-over{background:#dbe8fb!important;outline:2px dashed #0696D7;outline-offset:-3px}
    .so-kort{position:relative;border-radius:5px;padding:3px 5px;font-size:11px;line-height:1.25;font-weight:600;cursor:grab;white-space:pre-line;border:1px solid rgba(0,0,0,.08);flex:1}
    .so-kort.past{opacity:.55}
    .so-kort.bokat{border:2px solid #000}
    .so-kort.valt{outline:3px solid #0696D7;outline-offset:1px}
    .so-kort.dim{opacity:.18}
    .so-kort .v{display:block;font-size:10px;font-weight:400;opacity:.85}
    .so-anslut{float:right;margin:-1px -2px 0 3px;padding:0 4px;border-radius:3px;background:rgba(255,255,255,.7);color:inherit;font-weight:700;text-decoration:none}
    .so-anslut:hover{background:#fff}
    .so-lev{display:flex;flex-direction:column;gap:2px;min-height:34px}
    .so-chip{border-radius:4px;padding:2px 4px;font-size:10.5px;font-weight:600;color:#fff;white-space:pre-line;line-height:1.2}
    .so-remsa{display:flex;gap:6px;align-items:stretch;min-height:64px;overflow-x:auto;padding:6px 10px;border-top:1px solid #e0e0e0}
    .so-remsa .so-kort{flex:0 0 130px;min-height:50px}
    .so-remsa-lab{font-size:11px;color:#757575;font-weight:600;width:116px;flex:none;align-self:center}`;
  document.head.appendChild(s);
}

// ── Verktygsraden ─────────────────────────────────────────────────────────────

function soRitaVerktyg() {
  const el = document.getElementById('so-verktyg');
  if (!el) return;
  const f = _so.fil, knapp = 'text-sm rounded px-3 py-1.5 border border-ads-border bg-white hover:bg-ads-gray';
  const k = _so.konflikt;
  el.innerHTML = `
    <div class="flex items-center gap-2 flex-wrap px-4 py-2 bg-white border-b border-ads-border">
      <h2 class="text-sm font-semibold text-ads-text mr-2">Samordning</h2>
      <span class="text-[11px] text-ads-muted mr-auto">
        ${f.itemId ? `${soEsc(f.mapp?.sokvag || '')} / ${SO_FIL}${f.andrad ? ` · sparad ${soEsc(vkKortDatum(f.andrad))}${f.andradAv ? ` av ${soEsc(f.andradAv)}` : ''}` : ''}` : 'Inte sparad i projektet än'}
        ${_so.osparat ? '<span class="ml-1 text-amber-600 font-medium">● osparade ändringar</span>' : ''}
      </span>
      ${_so.vy === 'plan' ? `
        <button onclick="soAngra()" class="${knapp}" title="Ångra (Ctrl+Z)">Ångra</button>
        <button onclick="soNyttKort(null, null)" class="${knapp}">+ Nytt kort</button>
        <button onclick="soVeckolista()" class="${knapp}" title="Den här och nästa vecka som lista">Veckolista</button>
        <button onclick="soVisaLogg()" class="${knapp} ${_so.visaLogg ? 'ring-1 ring-ads-blue' : ''}">Logg</button>
        <button onclick="soVisaVy('installningar')" class="${knapp}">Inställningar</button>`
      : `<button onclick="soVisaVy('plan')" class="${knapp}">← Till planen</button>`}
      <button onclick="soExportera()" class="${knapp}">Exportera Excel</button>
      <button onclick="soSpara()" ${_so.sparar ? 'disabled' : ''}
              class="text-sm rounded px-3 py-1.5 bg-ads-blue text-white hover:bg-ads-blue-dark disabled:opacity-50">
        ${_so.sparar ? 'Sparar…' : 'Spara'}</button>
    </div>
    ${_so.dubletter ? `<p class="px-4 py-1 text-[11px] text-orange-700 bg-orange-50 border-b border-orange-200">
      Det finns ${_so.dubletter === 1 ? 'en fil till' : `${_so.dubletter} filer till`} med namnet ${SO_FIL} i projektet. Den senast ändrade används.</p>` : ''}
    ${k ? `
    <div class="px-4 py-2 bg-amber-50 border-b border-amber-300 text-sm text-amber-900 flex items-center gap-3 flex-wrap">
      <span>${soEsc(k.text)}</span>
      <button onclick="soLas()" class="${knapp}">Ladda om (mina ändringar försvinner)</button>
      <button onclick="soSpara(true)" class="text-sm rounded px-3 py-1.5 bg-red-600 text-white hover:bg-red-700">Spara ändå (skriver över)</button>
      <button onclick="_so.konflikt = null; soRitaVerktyg()" class="text-xs text-ads-muted hover:underline">Stäng</button>
    </div>` : ''}`;
}

function soVisaVy(vy) {
  _so.vy = vy;
  renderSamordning();
}

// ── Rutnätet ──────────────────────────────────────────────────────────────────

function soRitaPlan() {
  soRitaRutnat();
  soRitaRemsor();
  soRitaLeveranser();
}

function soRitaRutnat() {
  const ram = document.getElementById('so-rutnat-ram');
  if (!ram) return;
  const p = _so.plan, V = soVeckor(), idag = soIdag(), idagV = soMandag(idag);
  const rad = (lab, cell) => `<div class="so-lab">${lab}</div>${V.map(cell).join('')}`;

  let h = `<div class="so-horn">Vecka</div>` + V.map(v => `<div class="so-wk ${v === idagV ? 'idag' : ''}">V${soVecka(v)}</div>`).join('');
  h += rad('Måndag', v => `<div class="so-c so-mon ${v === idagV ? 'idag' : ''}">${soDm(v)}${v === idagV ? ' · idag' : ''}</div>`);
  h += rad('Händelser', v => `<div class="so-c so-txt font-semibold text-ads-muted" onclick="soSkrivText('handelser','${v}')" title="Klicka för att skriva en händelse">${soEsc(p.handelser[v] || '')}</div>`);
  h += rad('Anteckning', v => `<div class="so-c so-txt italic text-red-700" onclick="soSkrivText('anteckningar','${v}')" title="Klicka för att skriva en anteckning">${soEsc(p.anteckningar[v] || '')}</div>`);

  h += `<div class="so-sek"><span class="sticky left-1.5">MÖTESTIDER</span></div>`;
  for (const t of p.mottider) {
    h += rad(`${soEsc(t.namn)}<small>${SO_DAGAR[t.dag] || ''} ${soEsc(soTidText(t))}</small>`, v => {
      const kort = p.kort.filter(k => k.tid === t.id && k.vecka === v);
      const dag  = soDagar(v, (t.dag || 1) - 1);
      return `<div class="so-c so-slot ${dag < idag ? 'past' : ''}" data-v="${v}" data-t="${t.id}"
                   ondragover="soDragOver(event)" ondragleave="soDragLamna(event)" ondrop="soSlapp(event,'${v}','${t.id}')"
                   ondblclick="if (event.target === this) soNyttKort('${v}','${t.id}')">${kort.map(soKortHtml).join('')}</div>`;
    });
  }

  h += `<div class="so-sek"><span class="sticky left-1.5">LEVERANSER</span></div>`;
  for (const b of p.block) {
    h += `<div class="so-lab" style="background:${b.fyll};color:${b.text}">${soEsc(b.namn)}</div>`;
    h += V.map(v => {
      const lev = p.leveranser.filter(l => l.block === b.id && l.datum && soMandag(l.datum) === v && !/^utgår/i.test(l.status || ''));
      return `<div class="so-c so-lev">${lev.map(l => `
        <div class="so-chip" style="background:${/levererad/i.test(l.status || '') ? '#A6A6A6' : b.text};${/undantag/i.test(l.status || '') ? 'outline:2px solid #c00000;outline-offset:-2px' : ''}"
             title="${soEsc(`${l.disciplin} ${soDm(l.datum)}${l.status ? ` · ${l.status}` : ''}`)}">◆ ${soEsc(l.disciplin)} ${soDm(l.datum)}</div>`).join('')}</div>`;
    }).join('');
  }

  const forsta = !ram.firstChild;
  const sparad = ram.scrollLeft;
  ram.innerHTML = `<div class="so-g" style="grid-template-columns:110px repeat(${V.length},118px)">${h}</div>`;
  // Första gången börjar rutnätet veckan före den här; sedan står det kvar där man scrollat.
  ram.scrollLeft = forsta ? Math.max(0, V.indexOf(idagV) - 1) * 118 : sparad;
}

function soKortHtml(k) {
  const d = soKortDatum(k), f = soFarg(k), m = _so.markeratBlock;
  const cls = ['so-kort', d && d < soIdag() ? 'past' : '', k.status !== 'Förslag' ? 'bokat' : '',
    _so.valt === k.id ? 'valt' : '', m ? (k.block.includes(m) ? '' : 'dim') : ''].join(' ');
  const tid  = k.tid === SO_UTANFOR ? 'Utanför mötestid' : soTid(k.tid)?.namn;
  const tips = [k.namn, d ? `${soDm(d)} ${tid || ''}` : k.tid === SO_UTANFOR ? 'Utanför mötestid, ingen vecka vald' : 'Ej schemalagt',
    k.innehall, `Status: ${k.status}`, k.kommentar].filter(Boolean).join('\n');
  const vecka = k.tid === SO_UTANFOR ? `<span class="v">${k.vecka ? `V${soVecka(k.vecka)}` : 'Ingen vecka'}</span>` : '';
  const lank = soKortLank(k);
  const anslut = lank && k.tid && k.tid !== SO_UTANFOR
    ? `<a class="so-anslut" href="${soEsc(lank)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="Anslut till mötet">↗</a>` : '';
  return `<div class="${cls}" draggable="true" ondragstart="soDragStart(event,'${k.id}')" onclick="soValj('${k.id}')"
               oncontextmenu="soHogerklick(event,'${k.id}')"
               style="background:${f.fyll};color:${f.text}" title="${soEsc(tips)}">${anslut}${vecka}${soEsc(soEtikett(k))}</div>`;
}

function soRitaRemsor() {
  const el = document.getElementById('so-remsor');
  if (!el) return;
  const p = _so.plan;
  const utanfor = p.kort.filter(k => k.tid === SO_UTANFOR).sort((a, b) => (a.vecka || '9').localeCompare(b.vecka || '9'));
  const hylla   = p.kort.filter(k => !k.tid);
  const remsa = (id, lab, hjalp, kort, farg) => `
    <div class="so-remsa" style="background:${farg}" ondragover="soDragOver(event)" ondragleave="soDragLamna(event)" ondrop="soSlapp(event,null,'${id}')">
      <span class="so-remsa-lab">${lab}<br><span class="font-normal">${hjalp}</span></span>
      ${kort.map(soKortHtml).join('')}
    </div>`;
  el.innerHTML =
    remsa(SO_UTANFOR, 'Utanför mötestid', 'välj vecka på kortet', utanfor, '#f3f0fa') +
    remsa('', 'Ej schemalagt', 'dra hit för att avboka', hylla, '#fafaf9');
}

// Leveranslistan i sidopanelen. Klick på ett block tonar ned övriga kort.
function soRitaLeveranser() {
  const el = document.getElementById('so-lev');
  if (!el) return;
  const p = _so.plan, idag = soIdag();
  const kommande = p.leveranser.filter(l => l.datum && l.datum >= idag && !/^utgår/i.test(l.status || ''))
    .sort((a, b) => a.datum.localeCompare(b.datum));
  el.innerHTML = `
    <div class="bg-white border border-ads-border rounded p-3">
      <p class="text-xs font-semibold text-ads-text mb-1">Block</p>
      <div class="flex flex-wrap gap-1 mb-3">
        ${p.block.map(b => `<button onclick="soMarkeraBlock('${b.id}')"
            class="text-xs font-semibold rounded px-2 py-0.5 border" title="Visa bara blockets kort"
            style="background:${b.fyll};color:${b.text};border-color:${_so.markeratBlock === b.id ? b.text : 'transparent'}">${soEsc(b.namn)}</button>`).join('')}
        ${_so.markeratBlock ? `<button onclick="soMarkeraBlock(null)" class="text-xs text-ads-muted hover:underline">Visa alla</button>` : ''}
      </div>
      <p class="text-xs font-semibold text-ads-text mb-1">Kommande leveranser</p>
      ${kommande.length ? kommande.map(l => {
        const b = soBlock(l.block);
        return `<div class="grid grid-cols-[auto_1fr_auto] gap-2 items-center text-xs py-0.5">
          <span class="font-semibold rounded px-1" style="background:${b?.fyll || '#eee'};color:${b?.text || '#333'}">${soEsc(b?.namn || l.block)}</span>
          <span class="truncate">${soEsc(l.disciplin)}${l.status ? ` <span class="text-ads-muted">· ${soEsc(l.status)}</span>` : ''}</span>
          <span class="text-ads-muted">${soDm(l.datum)} V${soVecka(l.datum)}</span></div>`;
      }).join('') : `<p class="text-xs text-ads-muted">Inga kommande leveranser. Lägg till dem under Inställningar.</p>`}
    </div>`;
}

function soMarkeraBlock(id) {
  _so.markeratBlock = _so.markeratBlock === id ? null : id;
  soRitaPlan();
}

function soSkrivText(falt, vecka) {
  const nu  = _so.plan[falt][vecka] || '';
  const ny  = prompt(`${falt === 'handelser' ? 'Händelse' : 'Anteckning'} för V${soVecka(vecka)}:`, nu);
  if (ny === null || ny.trim() === nu) return;
  soSnap();
  if (ny.trim()) _so.plan[falt][vecka] = ny.trim(); else delete _so.plan[falt][vecka];
  soAndrat();
  soRitaRutnat();
}

// ── Dra och släpp ─────────────────────────────────────────────────────────────

let _soDrar = null;

function soDragStart(e, id) {
  _soDrar = id;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', id);
}

function soDragOver(e) {
  if (!_soDrar) return;
  e.preventDefault();
  e.currentTarget.classList.add('so-over');
}

function soDragLamna(e) {
  e.currentTarget.classList.remove('so-over');
}

// vecka + tid = en ruta i rutnätet. vecka null: tid är 'utanfor' eller '' (hyllan).
function soSlapp(e, vecka, tid) {
  e.preventDefault();
  e.currentTarget.classList.remove('so-over');
  const k = _so.plan.kort.find(x => x.id === _soDrar);
  _soDrar = null;
  if (!k) return;

  if (vecka === null) {
    if ((k.tid || '') === tid) return;
    soSnap();
    // Till utanför mötestid behålls veckan, till hyllan försvinner den.
    if (tid === SO_UTANFOR) k.tid = SO_UTANFOR;
    else { k.tid = null; k.vecka = null; }
  } else {
    if (k.vecka === vecka && k.tid === tid) return;
    soSnap();
    soFlyttaTill(k, vecka, tid);
  }
  _so.valt = k.id;
  soAndrat();
  soRitaPlan();
  soRitaRedigera();
}

// Flyttar kortet till en ruta. Ett kort som redan ligger där byter plats med det.
function soFlyttaTill(k, vecka, tid) {
  if (tid !== SO_UTANFOR) {
    const andra = _so.plan.kort.filter(x => x.vecka === vecka && x.tid === tid && x.id !== k.id);
    if (andra.length === 1) { andra[0].vecka = k.vecka; andra[0].tid = k.tid; }
  }
  k.vecka = vecka;
  k.tid   = tid;
}

// Piltangenter: ←/→ en vecka, ↑/↓ till mötestiden ovanför eller under.
function soPil(tangent) {
  const k = soValtKort();
  if (!k?.tid || !k.vecka) return;
  let { vecka, tid } = k;
  if (tangent === 'ArrowLeft' || tangent === 'ArrowRight') {
    vecka = soDagar(vecka, tangent === 'ArrowLeft' ? -7 : 7);
  } else {
    if (tid === SO_UTANFOR) return;
    const t = _so.plan.mottider, i = t.findIndex(x => x.id === tid) + (tangent === 'ArrowUp' ? -1 : 1);
    if (i < 0 || i >= t.length) return;
    tid = t[i].id;
  }
  soSnap();
  soFlyttaTill(k, vecka, tid);
  soAndrat();
  soRitaPlan();
  soRitaRedigera();
  document.querySelector('#so-root .so-kort.valt')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// Högerklick: markera kortet och visa Upprepa i panelen.
function soHogerklick(e, id) {
  e.preventDefault();
  _so.valt = id;
  _so.oppenUpprepa = true;
  soRitaPlan();
  soRitaRedigera();
  const el = document.getElementById('so-upprepa');
  el?.scrollIntoView({ block: 'nearest' });
  el?.querySelector('select')?.focus();
}

// Kopior av kortet på samma mötestid var n:e vecka till och med en vecka.
// Veckor där mötestiden redan är upptagen hoppas över.
function soUpprepa() {
  const k = soValtKort();
  if (!k?.vecka || !k.tid || k.tid === SO_UTANFOR) return;
  const steg = Number(document.getElementById('so-upp-steg')?.value) || 1;
  const till = document.getElementById('so-upp-till')?.value;
  if (!till) return;
  soSnap();
  let nya = 0, upptagna = 0;
  for (let v = soDagar(k.vecka, 7 * steg); v <= till; v = soDagar(v, 7 * steg)) {
    if (_so.plan.kort.some(x => x.vecka === v && x.tid === k.tid)) { upptagna++; continue; }
    _so.plan.kort.push({ ...k, id: soNyttId('k'), vecka: v, block: [...k.block], status: 'Förslag', kommentar: '' });
    nya++;
  }
  if (!nya) { _so.angra.pop(); return vkToast(upptagna ? 'Alla veckorna var redan upptagna.' : 'Inga veckor att lägga till.', 'red'); }
  soAndrat();
  soRitaPlan();
  vkToast(`Lade till ${nya} möten${upptagna ? `. ${upptagna} ${upptagna === 1 ? 'vecka var upptagen' : 'veckor var upptagna'} och hoppades över` : ''}. Ctrl+Z ångrar.`);
}

function soUpprepaHtml(k) {
  if (!k.vecka || !k.tid || k.tid === SO_UTANFOR) return '';
  const ruta = 'border border-ads-border rounded px-1 py-1 text-xs';
  const veckor = Array.from({ length: 30 }, (_, i) => soDagar(k.vecka, 7 * (i + 1)));
  const tid = soTid(k.tid);
  return `
    <details id="so-upprepa" class="border-t border-ads-border pt-2" ${_so.oppenUpprepa ? 'open' : ''} ontoggle="_so.oppenUpprepa = this.open">
      <summary class="text-[11px] text-ads-muted cursor-pointer select-none">Upprepa mötet</summary>
      <div class="mt-2 text-xs text-ads-text space-y-2">
        <p>Samma mötestid (${soEsc(tid?.namn || '')})
          <select id="so-upp-steg" class="${ruta}">
            ${[1, 2, 3, 4].map(n => `<option value="${n}" ${n === 2 ? 'selected' : ''}>${n === 1 ? 'varje vecka' : `var ${n}:e vecka`}</option>`).join('')}
          </select>
          till och med
          <select id="so-upp-till" class="${ruta}">
            ${veckor.map((v, i) => `<option value="${v}" ${i === 7 ? 'selected' : ''}>V${soVecka(v)}</option>`).join('')}
          </select></p>
        <button onclick="soUpprepa()" class="border border-ads-border rounded px-2 py-1 hover:bg-ads-gray">Lägg till möten</button>
        <p class="text-[11px] text-ads-muted">Upptagna veckor hoppas över. De nya korten får status Förslag.</p>
      </div>
    </details>`;
}

// ── Kort: välja, skapa, ändra, ta bort ────────────────────────────────────────

function soValj(id) {
  _so.valt = _so.valt === id ? null : id;
  soRitaPlan();
  soRitaRedigera();
}

function soNyttKort(vecka, tid) {
  soSnap();
  const k = {
    id: soNyttId('k'), vecka: tid ? vecka : null, tid: tid || null, block: [],
    namn: '', innehall: '', status: 'Förslag', kommentar: '',
  };
  _so.plan.kort.push(k);
  _so.valt = k.id;
  soAndrat();
  soRitaPlan();
  soRitaRedigera();
  vkToast('Nytt kort. Välj block i panelen till höger.');
}

function soTaBortKort(id) {
  const k = _so.plan.kort.find(x => x.id === id);
  if (!k) return;
  soSnap();
  _so.plan.kort = _so.plan.kort.filter(x => x.id !== id);
  _so.valt = null;
  soAndrat();
  soRitaPlan();
  soRitaRedigera();
  vkToast(`Tog bort ${k.namn || 'kortet'}. Ctrl+Z ångrar.`);
}

function soValtKort() {
  return _so.plan?.kort.find(k => k.id === _so.valt) || null;
}

// Fält i panelen. Textfälten ritar bara om planen, inte panelen, så att
// markören stannar kvar där man skriver.
function soAndraFalt(falt, varde, ritaPanel = false) {
  const k = soValtKort();
  if (!k) return;
  if (!_so.angraFalt) { soSnap(); _so.angraFalt = true; }
  const varAuto = k.namn === soAutoNamn(k.block);
  if (falt === 'block') {
    k.block = k.block.includes(varde) ? k.block.filter(b => b !== varde) : _so.plan.block.map(b => b.id).filter(b => b === varde || k.block.includes(b));
    if (varAuto || !k.namn) k.namn = soAutoNamn(k.block);
  } else if (falt === 'vecka') {
    k.vecka = varde || null;
  } else {
    k[falt] = varde;
  }
  soAndrat();
  soRitaPlan();
  if (ritaPanel) soRitaRedigera();
}

function soRitaRedigera() {
  const el = document.getElementById('so-redigera');
  if (!el) return;
  _so.angraFalt = false;
  const k = soValtKort(), p = _so.plan;
  const ruta = 'w-full border border-ads-border rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-ads-blue';
  const etikett = t => `<label class="block text-[11px] text-ads-muted mb-0.5">${t}</label>`;
  if (!k) {
    el.innerHTML = `
      <div class="bg-white border border-ads-border rounded p-3 text-xs text-ads-muted">
        Klicka på ett kort för att ändra det. Dra korten mellan tider; släpps ett kort på en upptagen
        tid byter de plats. Dubbelklicka på en tom tid, eller använd + Nytt kort, för att skapa ett.
        Högerklick upprepar ett möte. Piltangenterna flyttar markerat kort en vecka
        eller en mötestid. <kbd class="border rounded px-1">Delete</kbd> tar bort markerat kort och
        <kbd class="border rounded px-1">Ctrl+Z</kbd> ångrar.</div>`;
    return;
  }
  const d = soKortDatum(k), V = soVeckor();
  const tidRad = k.tid === SO_UTANFOR
    ? `${etikett('Utanför mötestid – vecka (räknas som veckans fredag)')}
       <select class="${ruta}" onchange="soAndraFalt('vecka', this.value, true)">
         <option value="">Ingen vecka</option>
         ${V.map(v => `<option value="${v}" ${k.vecka === v ? 'selected' : ''}>V${soVecka(v)} · fre ${soDm(soDagar(v, 4))}</option>`).join('')}
       </select>`
    : `${etikett('Tid')}<p class="text-sm font-medium">${d ? `${soEsc(soTid(k.tid)?.namn || '')} ${soDm(d)} (V${soVecka(d)})` : 'Ej schemalagt'}
       <span class="text-xs text-ads-muted font-normal">– flytta genom att dra kortet</span></p>`;

  el.innerHTML = `
    <div class="bg-white border border-ads-border rounded p-3 space-y-2">
      <div>${tidRad}</div>
      <div>${etikett('Block')}
        <div class="flex flex-wrap gap-1">${p.block.map(b => {
          const pa = k.block.includes(b.id);
          return `<button onclick="soAndraFalt('block','${b.id}',true)" class="text-xs font-semibold rounded px-2 py-0.5 border"
                   style="${pa ? `background:${b.fyll};color:${b.text};border-color:${b.text}` : 'color:#999;border-color:#ddd'}">${soEsc(b.namn)}</button>`;
        }).join('')}</div></div>
      <div>${etikett('Mötesnamn')}
        <div class="flex gap-1"><input class="${ruta}" value="${soEsc(k.namn)}" oninput="soAndraFalt('namn', this.value)">
        <button onclick="soAndraFalt('namn', soAutoNamn(soValtKort().block), true)" title="Standardnamn utifrån blocken"
                class="text-xs border border-ads-border rounded px-2 hover:bg-ads-gray">Auto</button></div></div>
      <div>${etikett('Innehåll')}<input class="${ruta}" value="${soEsc(k.innehall)}" oninput="soAndraFalt('innehall', this.value)"></div>
      <div>${etikett('Status')}
        <select class="${ruta}" onchange="soAndraFalt('status', this.value, true)">
          ${SO_STATUS.map(s => `<option ${k.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div>${etikett('Kommentar')}<textarea class="${ruta}" rows="2" oninput="soAndraFalt('kommentar', this.value)">${soEsc(k.kommentar)}</textarea></div>
      ${soKallelseHtml(k)}
      ${soUpprepaHtml(k)}
      <div class="flex flex-wrap gap-1 pt-1">
        <button onclick="soDuplicera()" class="text-xs border border-ads-border rounded px-2 py-1 hover:bg-ads-gray">Duplicera</button>
        ${k.tid !== SO_UTANFOR ? `<button onclick="soFlytta('${SO_UTANFOR}')" class="text-xs border border-ads-border rounded px-2 py-1 hover:bg-ads-gray">Utanför mötestid</button>` : ''}
        ${k.tid ? `<button onclick="soFlytta('')" class="text-xs border border-ads-border rounded px-2 py-1 hover:bg-ads-gray">Till hyllan</button>` : ''}
        <button onclick="soTaBortKort('${k.id}')" class="ml-auto text-xs border border-red-200 text-red-600 rounded px-2 py-1 hover:bg-red-50">Ta bort</button>
      </div>
    </div>`;
}

function soFlytta(tid) {
  const k = soValtKort();
  if (!k) return;
  soSnap();
  if (tid === SO_UTANFOR) k.tid = SO_UTANFOR;
  else { k.tid = null; k.vecka = null; }
  soAndrat();
  soRitaPlan();
  soRitaRedigera();
}

function soDuplicera() {
  const k = soValtKort();
  if (!k) return;
  soSnap();
  const n = { ...k, id: soNyttId('k'), vecka: null, tid: null, block: [...k.block], status: 'Förslag' };
  _so.plan.kort.push(n);
  _so.valt = n.id;
  soAndrat();
  soRitaPlan();
  soRitaRedigera();
}

// Ctrl+Z och Delete gäller bara när fliken visas och man inte skriver i ett fält.
document.addEventListener('keydown', e => {
  if (!document.getElementById('so-root') || !_so?.laddad) return;
  const skriver = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !skriver) { e.preventDefault(); soAngra(); }
  else if (e.key === 'Delete' && !skriver && _so.valt) soTaBortKort(_so.valt);
  else if (/^Arrow(Left|Right|Up|Down)$/.test(e.key) && !skriver && _so.valt && _so.vy === 'plan' && !_so.lista
           && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); soPil(e.key); }
  else if (e.key === 'Escape' && _so.lista) soVeckolista(null);
  else if (e.key === 'Escape' && !skriver) { _so.valt = null; _so.markeratBlock = null; soRitaPlan(); soRitaRedigera(); }
});
