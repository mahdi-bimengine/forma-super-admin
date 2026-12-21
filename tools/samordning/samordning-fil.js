// samordning-fil.js — fliken Samordning: planen som fil i projektet, import
// från den gamla Excel-planen och export till Excel.
//
// Planen ligger i en JSON-fil med fast namn i en mapp som väljs första gången
// någon sparar. Filen hittas sedan med ACC:s mappsökning, var den än ligger,
// som Granskningars sparade filter. Ligger den på flera ställen används den
// senast ändrade.
//
// Flera kan ändra planen. Versionen som lästes in sparas, och före varje
// sparning kollas att filen inte har fått en nyare version. Har den det får
// användaren välja mellan att ladda om och att skriva över. ACC behåller de
// gamla versionerna.

const SO_FIL     = 'samordningsplan.json';
const SO_FILTYP  = 'forma-console-samordningsplan';

// Mötestider för en ny plan. Två parallella på torsdag förmiddag.
function soStandardTider() {
  return [
    { id: 'ons',    namn: 'Ons em',   dag: 3, start: '13:00', slut: '16:00' },
    { id: 'torfm1', namn: 'Tor fm A', dag: 4, start: '10:00', slut: '12:00' },
    { id: 'torfm2', namn: 'Tor fm B', dag: 4, start: '10:00', slut: '12:00' },
    { id: 'torem',  namn: 'Tor em',   dag: 4, start: '',      slut: ''      },
  ];
}

// Färger som nya block får i tur och ordning: textfärg och bakgrund.
const SO_PALETT = [
  ['#C62828', '#F6C9C4'], ['#1B6B2A', '#C9DDCB'], ['#D35400', '#FFF3A6'], ['#1A2FA8', '#C7DDF5'],
  ['#7A1E3A', '#DDBFC6'], ['#B01AB0', '#F9C8F4'], ['#00695C', '#B2DFDB'], ['#5D4037', '#D7CCC8'],
];

function soTomPlan() {
  return {
    mottider: soStandardTider(), block: [],
    kort: [], leveranser: [], handelser: {}, anteckningar: {}, veckor: { fran: null, till: null }, namnprefix: '',
    logg: [],
  };
}

// Fyller i det som saknas, så att äldre eller handskrivna filer går att öppna.
function soNormalisera(d) {
  const p = { ...soTomPlan(), ...(d || {}) };
  for (const f of ['mottider', 'block', 'kort', 'leveranser', 'logg']) if (!Array.isArray(p[f])) p[f] = soTomPlan()[f];
  for (const f of ['handelser', 'anteckningar']) if (!p[f] || typeof p[f] !== 'object') p[f] = {};
  if (!p.veckor || typeof p.veckor !== 'object') p.veckor = { fran: null, till: null };
  p.kort = p.kort.map(k => ({
    id: k.id || soNyttId('k'), vecka: k.vecka || null, tid: k.tid || null,
    block: Array.isArray(k.block) ? k.block : [],
    namn: k.namn || '', innehall: k.innehall || '', status: SO_STATUS.includes(k.status) ? k.status : 'Förslag', kommentar: k.kommentar || '',
    lank: k.lank || '', deltagare: k.deltagare || '',
  }));
  // Möteslänk och deltagare för blockets mötesserie.
  p.block = p.block.map(b => ({ ...b, lank: b.lank || '', deltagare: b.deltagare || '' }));
  p.leveranser = p.leveranser.map(l => ({ id: l.id || soNyttId('l'), block: l.block || '', disciplin: l.disciplin || '', datum: l.datum || null, status: l.status || '' }));
  return p;
}

// ── Läsa ──────────────────────────────────────────────────────────────────────

// Filen som senast öppnades i projektet, per webbläsare. Används när
// mappsökningen inte hittar planen (sökningen kräver läsrätt i toppmappen och
// ACC:s sökindex kan ligga efter).
const soMinneNyckel = projektId => `forma-console:samordning:${projektId}`;
function soMinnsFil(projektId, itemId) {
  try {
    if (itemId) localStorage.setItem(soMinneNyckel(projektId), itemId);
    else localStorage.removeItem(soMinneNyckel(projektId));
  } catch { /* Utan lagring får man välja filen igen nästa gång. */ }
}
function soMindFil(projektId) {
  try { return localStorage.getItem(soMinneNyckel(projektId)); } catch { return null; }
}

async function soHittaFil(projektId) {
  const toppar  = await getTopFolders(_hubs[_hubIdx].id, projektId);
  const traffar = [];
  let sokfel = 0;
  for (const topp of toppar) {
    try {
      traffar.push(...await searchFolder(projektId, topp.id, SO_FIL));
    } catch {
      // En toppmapp som inte går att söka i ska inte stoppa resten. Antalet
      // visas, och filen kan då pekas ut med Öppna befintlig plan.
      sokfel++;
    }
  }
  const filer = [...new Map(traffar.map(t => [t.itemId, t])).values()]
    .sort((a, b) => String(b.andrad || '').localeCompare(String(a.andrad || '')));
  return { filer, dubletter: Math.max(0, filer.length - 1), sokfel };
}

async function soLas() {
  const projektId = _currentProject.id;
  Object.assign(_so, { laddar: true, laddad: false, fel: null, tom: false, konflikt: null, sokfel: 0, mappval: null });
  renderSamordning();
  try {
    const { filer, dubletter, sokfel } = await soHittaFil(projektId);
    if (_currentProject?.id !== projektId) return;
    let itemId = filer[0]?.itemId || null;
    // Sökningen hittade inget: prova filen som öppnades förra gången.
    if (!itemId) {
      const mind = soMindFil(projektId);
      const tip = mind ? await getItemTip(projektId, mind).catch(() => null) : null;
      if (_currentProject?.id !== projektId) return;
      if (tip?.id && !/deleted/i.test(tip.attributes?.extension?.type || '')) itemId = mind;
      else if (mind) soMinnsFil(projektId, null);
    }
    if (!itemId) {
      Object.assign(_so, { laddar: false, tom: true, dubletter: 0, sokfel });
      return renderSamordning();
    }
    await soLasFil(projektId, itemId, dubletter);
  } catch (err) {
    if (_currentProject?.id !== projektId) return;
    Object.assign(_so, { laddar: false, fel: vkFelText(err) });
  }
  renderSamordning();
}

// Öppnar en vald fil (Öppna befintlig plan) i stället för den sökningen ger.
async function soOppnaVald(itemId) {
  const projektId = _currentProject.id;
  Object.assign(_so, { laddar: true, fel: null, tom: false, mappval: null });
  renderSamordning();
  try {
    await soLasFil(projektId, itemId, 0);
  } catch (err) {
    if (_currentProject?.id !== projektId) return;
    Object.assign(_so, { laddar: false, tom: true });
    vkToast(`Kunde inte öppna filen: ${vkFelText(err)}`, 'red');
  }
  renderSamordning();
}

async function soLasFil(projektId, itemId, dubletter) {
  const [text, tip, mapp] = await Promise.all([
    readTextFile(projektId, itemId),
    getItemTip(projektId, itemId),
    getItemParent(projektId, itemId).catch(() => null),
  ]);
  if (_currentProject?.id !== projektId) return;
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`${SO_FIL} i projektet är inte giltig JSON.`); }
  if (data?.typ && data.typ !== SO_FILTYP) throw new Error(`${SO_FIL} i projektet är inte en samordningsplan.`);
  const plan = soNormalisera(data);
  soAutoGenomfort(plan);
  Object.assign(_so, {
    plan, dubletter, osparat: false, angra: [], valt: null, loggNotis: null,
    fil: { itemId, versionId: tip?.id || null, andrad: data.sparad || tip?.attributes?.lastModifiedTime || null,
           andradAv: data.sparadAv || tip?.attributes?.lastModifiedUserName || null,
           mapp: mapp ? { id: mapp.id, sokvag: vkMappNamnAv(mapp) } : null },
    laddad: true, laddar: false,
  });
  soSattBas();
  soMinnsFil(projektId, itemId);
}

function soNyPlan() {
  Object.assign(_so, { plan: soTomPlan(), laddad: true, tom: false, osparat: true, angra: [], vy: 'installningar', loggNotis: 'Skapade planen' });
  soSattBas();
  renderSamordning();
  vkToast('Ny plan. Lägg till block och leveranser och spara sedan.');
}

// ── Spara ─────────────────────────────────────────────────────────────────────

async function soSpara(skrivOver = false) {
  if (_so.sparar || !_so.plan) return;
  const projektId = _currentProject.id;
  const f = _so.fil;

  // Första gången: mappen väljs i panelen under verktygsraden.
  if (!f.itemId && !_so.mappval?.vald) {
    soMappval();
    soRitaMappval();
    return vkToast('Välj mappen där planen ska ligga, och spara igen.', 'red');
  }

  _so.sparar = true;
  soRitaVerktyg();
  try {
    // Har någon annan sparat sedan planen lästes in?
    if (!skrivOver) {
      if (f.itemId) {
        const tip = await getItemTip(projektId, f.itemId);
        if (tip?.id && f.versionId && tip.id !== f.versionId) {
          const vem = tip.attributes?.lastModifiedUserName || 'någon';
          const nar = tip.attributes?.lastModifiedTime ? vkKortDatum(tip.attributes.lastModifiedTime) : '';
          throw Object.assign(new Error(''), { konflikt: `${vem} har sparat planen ${nar} efter att du öppnade den.` });
        }
      } else {
        const { filer } = await soHittaFil(projektId);
        if (filer.length) throw Object.assign(new Error(''), { konflikt: 'Någon har skapat en samordningsplan i projektet under tiden.' });
      }
    }

    const mapp = f.itemId ? f.mapp : _so.mappval.vald;
    if (!mapp?.id) throw new Error('mappen där filen ligger gick inte att läsa');
    const sparad = new Date().toISOString();
    const sparadAv = _profile?.name || _profile?.email || '';
    // Loggen: det som ändrats sedan planen lästes in, nyaste sist.
    const rader = soLoggRader();
    if (skrivOver) rader.push('Sparade över en nyare version');
    const logg = [...(_so.plan.logg || []), ...rader.map(text => ({ tid: sparad, av: sparadAv, text }))].slice(-SO_LOGG_MAX);
    const text = JSON.stringify({ typ: SO_FILTYP, version: 1, sparad, sparadAv, ..._so.plan, logg }, null, 2);
    const itemId = await writeTextFile(projektId, mapp.id, SO_FIL, text, f.itemId);
    const tip = await getItemTip(projektId, itemId).catch(() => null);
    if (_currentProject?.id !== projektId) return;
    _so.fil = { itemId, versionId: tip?.id || null, andrad: sparad, andradAv: sparadAv, mapp };
    soMinnsFil(projektId, itemId);
    _so.plan.logg = logg;
    Object.assign(_so, { osparat: false, konflikt: null, mappval: null, loggNotis: null });
    soSattBas();
    soRitaLogg();
    vkToast('Samordningsplanen är sparad i projektet.');
  } catch (err) {
    if (err.konflikt) _so.konflikt = { text: err.konflikt };
    else vkToast(`Kunde inte spara: ${vkFelText(err)}`, 'red');
  }
  _so.sparar = false;
  soRitaVerktyg();
  soRitaMappval();
}

// ── Mappval första gången ─────────────────────────────────────────────────────

// Samma mappträd används för att öppna en befintlig plan: då visas även
// JSON-filerna i mapparna, och ett klick på en fil öppnar den.
function soFilval() {
  if (_so.mappval && !_so.mappval.filer) _so.mappval = null;
  soMappval(true);
  soRitaMappval();
}

function soMappval(filer = false) {
  if (!_so.mappval) {
    _so.mappval = { topp: { laddar: true }, innehall: new Map(), oppna: new Set(), vald: null, noder: [], filer };
    getTopFolders(_hubs[_hubIdx].id, _currentProject.id)
      .then(items => { _so.mappval && (_so.mappval.topp = { items }); })
      .catch(err => { _so.mappval && (_so.mappval.topp = { fel: vkFelText(err) }); })
      .finally(soRitaMappval);
  }
  return _so.mappval;
}

function soMappnod(id, namn, sokvag) {
  const noder = _so.mappval.noder;
  let i = noder.findIndex(n => n.id === id);
  if (i === -1) i = noder.push({ id, namn, sokvag }) - 1;
  return i;
}

async function soMappOppna(i) {
  const m = _so.mappval, nod = m?.noder[i];
  if (!nod) return;
  if (m.oppna.has(nod.id)) { m.oppna.delete(nod.id); return soRitaMappval(); }
  m.oppna.add(nod.id);
  if (!m.innehall.has(nod.id)) {
    m.innehall.set(nod.id, { laddar: true });
    soRitaMappval();
    try {
      m.innehall.set(nod.id, { items: await getFolderContents(_currentProject.id, nod.id) });
    } catch (err) {
      m.innehall.set(nod.id, { fel: vkFelText(err) });
    }
  }
  soRitaMappval();
}

function soMappValj(i) {
  const m = _so.mappval, nod = m?.noder[i];
  if (!nod) return;
  m.vald = m.vald?.id === nod.id ? null : { id: nod.id, sokvag: nod.sokvag };
  soRitaMappval();
}

function soRitaMappval() {
  const el = document.getElementById('so-mapp');
  if (!el) return;
  const m = _so.mappval;
  if (!m || (_so.fil.itemId && !m.filer)) { el.innerHTML = ''; return; }
  const trad = m.topp.laddar ? `<p class="text-xs text-ads-muted px-3 py-3">Läser mappar…</p>`
    : m.topp.fel ? `<p class="text-xs text-red-600 px-3 py-3">${soEsc(m.topp.fel)}</p>`
    : soMappnoder(m.topp.items, 0, '') || `<p class="text-xs text-ads-muted px-3 py-3">Inga mappar.</p>`;
  if (m.filer) {
    el.innerHTML = `
    <div class="mt-4 bg-white border border-ads-border rounded p-3">
      <p class="text-xs text-ads-text mb-1">
        Fäll ut mapparna och klicka på planfilen (${SO_FIL}) för att öppna den.
        Fliken hittar den sedan direkt i den här webbläsaren.</p>
      <div class="border border-ads-border rounded max-h-72 overflow-auto py-1">${trad}</div>
      <button onclick="_so.mappval = null; soRitaMappval()" class="text-xs text-ads-muted hover:underline mt-2">Avbryt</button>
    </div>`;
    return;
  }
  el.innerHTML = `
    <div class="px-4 py-3 bg-white border-b border-ads-border">
      <p class="text-xs text-ads-text mb-1">
        Välj mappen där ${SO_FIL} ska ligga. Alla med läsrätt i mappen kan öppna planen,
        och den som ska spara behöver kunna skapa filer där.</p>
      <div class="border border-ads-border rounded max-h-56 overflow-auto py-1">${trad}</div>
      <div class="flex items-center gap-3 mt-2">
        <span class="text-[11px] ${m.vald ? 'text-ads-blue' : 'text-ads-muted italic'}">${m.vald ? `Vald mapp: ${soEsc(m.vald.sokvag)}` : 'Ingen mapp vald.'}</span>
        <button onclick="soSpara()" ${m.vald ? '' : 'disabled'} class="text-sm rounded px-3 py-1 bg-ads-blue text-white disabled:opacity-40">Spara här</button>
        <button onclick="_so.mappval = null; soRitaMappval()" class="text-xs text-ads-muted hover:underline">Avbryt</button>
      </div>
    </div>`;
}

function soMappnoder(items, djup, foralder) {
  const m = _so.mappval;
  return (items || []).filter(it => it.type === 'folders' && !it.attributes?.hidden).map(it => {
    const namn = vkMappNamnAv(it), sokvag = foralder ? `${foralder} / ${namn}` : namn;
    const i = soMappnod(it.id, namn, sokvag), oppen = m.oppna.has(it.id), vald = m.vald?.id === it.id, inne = m.innehall.get(it.id);
    const indrag = `padding-left:${30 + (djup + 1) * 18}px`;
    const under = !oppen ? ''
      : inne?.laddar ? `<p class="text-xs text-ads-muted py-1" style="${indrag}">Läser…</p>`
      : inne?.fel    ? `<p class="text-xs text-red-600 py-1" style="${indrag}">${soEsc(inne.fel)}</p>`
      : soMappnoder(inne?.items, djup + 1, sokvag) + (m.filer ? soFilnoder(inne?.items, djup + 1) : '');
    return `
      <div class="flex items-center gap-1.5 py-1 pr-3 rounded hover:bg-ads-gray text-sm select-none" style="padding-left:${8 + djup * 18}px">
        <button onclick="soMappOppna(${i})" aria-label="${oppen ? 'Fäll ihop' : 'Fäll ut'}" class="text-ads-muted p-0.5">
          <svg class="w-3.5 h-3.5 transition-transform ${oppen ? 'rotate-90' : ''}" fill="none" viewBox="0 0 20 20">
            <path stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M7 5l6 5-6 5"/></svg>
        </button>
        <button onclick="soMappValj(${i})" class="flex items-center gap-2 flex-1 min-w-0 text-left">
          <span class="w-3.5 h-3.5 shrink-0 rounded-full ${vald ? 'border-4 border-ads-blue' : 'border border-ads-muted'}"></span>
          <span class="truncate ${vald ? 'text-ads-blue font-medium' : 'text-ads-text'}">${soEsc(namn)}</span>
        </button>
      </div>${under}`;
  }).join('');
}

function soFilnoder(items, djup) {
  const filer = (items || []).filter(it => it.type === 'items' && !it.attributes?.hidden && /\.json$/i.test(vkMappNamnAv(it)));
  if (!filer.length) return '';
  return filer.map(it => {
    const namn = vkMappNamnAv(it), plan = namn.toLowerCase() === SO_FIL;
    return `
      <button onclick="soOppnaVald('${soEsc(it.id)}')" class="flex items-center gap-2 w-full py-1 pr-3 rounded hover:bg-ads-gray text-sm text-left" style="padding-left:${30 + djup * 18}px">
        <span class="text-ads-muted">📄</span>
        <span class="truncate ${plan ? 'text-ads-blue font-medium' : 'text-ads-text'}">${soEsc(namn)}</span>
      </button>`;
  }).join('');
}

// ── Import från den gamla Excel-planen ────────────────────────────────────────
// Läser flikarna Samordningsschema, Leveranser och Tidslinje i den Excel-fil som
// den fristående planeraren sparade. Ersätter allt i den öppna planen (ångra
// fungerar). Datum läses som Excels serienummer, så att tidszonen inte spelar in.

function soValjExcel() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.xlsx';
  inp.onchange = async () => {
    const fil = inp.files[0];
    if (!fil) return;
    try {
      soImportera(XLSX.read(await fil.arrayBuffer(), { type: 'array' }));
    } catch (err) {
      vkToast(`Kunde inte läsa Excel-filen: ${vkFelText(err)}`, 'red');
    }
  };
  inp.click();
}

const soSerieTillDatum = n => typeof n === 'number' ? soFranD(new Date(Math.round((n - 25569) * 864e5))) : null;

function soImportera(bok) {
  const rader = namn => {
    const blad = bok.Sheets[namn];
    return blad ? XLSX.utils.sheet_to_json(blad, { header: 1, raw: true, defval: null }) : null;
  };
  const schema = rader('Samordningsschema'), lev = rader('Leveranser'), tl = rader('Tidslinje');
  if (!schema) throw new Error('fliken Samordningsschema saknas');

  const plan = _so.plan ? soNormalisera(JSON.parse(JSON.stringify(_so.plan))) : soTomPlan();
  plan.kort = []; plan.leveranser = []; plan.handelser = {}; plan.anteckningar = {};
  const blockIds = new Set();
  const delaBlock = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

  // Mötestid ur Dag och Tid. Tor fm hamnar på första torsdagsförmiddagen.
  const tidAv = (dag, tid) => {
    if (tid === 'Utanför mötestid') return SO_UTANFOR;
    const n = { Mån: 1, Tis: 2, Ons: 3, Tor: 4, Fre: 5 }[dag];
    if (!n) return null;
    const pa = plan.mottider.filter(t => t.dag === n);
    if (/^\d/.test(String(tid || ''))) return (pa.find(t => t.start && t.start < '12:00') || pa[0])?.id || null;
    return (pa.find(t => !t.start || t.start >= '12:00') || pa.at(-1))?.id || null;
  };

  for (const r of schema.slice(5)) {
    const [, , dag, datumSerie, tid, namn, block, , innehall, , , status, kommentar] = r;
    if (!namn || status === 'Ledig') continue;
    const datum = soSerieTillDatum(datumSerie);
    const prefixSlut = String(namn).indexOf('Block ');
    if (!plan.namnprefix && prefixSlut > 0) plan.namnprefix = String(namn).slice(0, prefixSlut);
    const b = delaBlock(block);
    b.forEach(x => blockIds.add(x));
    plan.kort.push({
      id: soNyttId('k'), vecka: datum ? soMandag(datum) : null, tid: tidAv(dag, tid), block: b,
      // Spåret (Installationer, Bygg …) används inte längre och tas bort ur namnet.
      namn: (prefixSlut >= 0 ? String(namn).slice(prefixSlut) : String(namn)).replace(/ (Bygg & Grund|Bygg & Installationer|Installationer|Bygg|Undertak|Grund)$/, ''),
      innehall: innehall || '', status: SO_STATUS.includes(status) ? status : 'Förslag', kommentar: kommentar || '',
    });
  }
  // Kort med tid men utan datum (utom utanför mötestid) läggs på hyllan.
  plan.kort.forEach(k => { if (!k.vecka && k.tid !== SO_UTANFOR) k.tid = null; });

  for (const r of (lev || []).slice(4)) {
    const [block, disciplin, , , datumSerie, , , , , , , status] = r;
    if (!block) continue;
    blockIds.add(String(block));
    plan.leveranser.push({ id: soNyttId('l'), block: String(block), disciplin: disciplin || '', datum: soSerieTillDatum(datumSerie), status: status || '' });
  }

  // Händelser och anteckningar per vecka ur Tidslinje (rad 4–7). IDAG är en formel, inte en händelse.
  if (tl) {
    const [vRad, mRad, hRad, aRad] = [tl[3] || [], tl[4] || [], tl[5] || [], tl[6] || []];
    vRad.forEach((v, c) => {
      const mandag = soSerieTillDatum(mRad[c]);
      if (!/^V\d+$/.test(String(v || '')) || !mandag) return;
      if (hRad[c] && hRad[c] !== 'IDAG') plan.handelser[mandag] = String(hRad[c]);
      if (aRad[c]) plan.anteckningar[mandag] = String(aRad[c]);
    });
  }

  // Block som inte finns i planen läggs till med nästa färg. C1 och C2 delar färg.
  const ordning = [...blockIds].sort((a, b) => a.localeCompare(b, 'sv', { numeric: true }));
  for (const id of ordning) {
    if (plan.block.some(b => b.id === id)) continue;
    const grupp = id.replace(/\d+$/, '');
    const syskon = plan.block.find(b => b.id.replace(/\d+$/, '') === grupp);
    const [text, fyll] = syskon ? [syskon.text, syskon.fyll] : SO_PALETT[new Set(plan.block.map(b => b.fyll)).size % SO_PALETT.length];
    plan.block.push({ id, namn: `Block ${id}`, text, fyll });
  }

  if (_so.plan) soSnap();
  Object.assign(_so, { plan, laddad: true, tom: false, osparat: true, vy: 'plan', valt: null,
    loggNotis: `Importerade planen från Excel (${plan.kort.length} möten, ${plan.leveranser.length} leveranser)` });
  renderSamordning();
  vkToast(`Importerade ${plan.kort.length} möten och ${plan.leveranser.length} leveranser. Kontrollera och spara.`);
}

// ── Export till Excel ─────────────────────────────────────────────────────────
// En lista med alla möten, en veckovy (mötestider × veckor) och leveranserna.

function soExportera() {
  if (typeof XLSX === 'undefined') return vkToast('Excel-biblioteket har inte laddats. Ladda om sidan.', 'red');
  const p = _so.plan, V = soVeckor();
  const blocknamn = k => k.block.map(id => soBlock(id)?.namn || id).join(', ');
  const tidnamn = k => k.tid === SO_UTANFOR ? 'Utanför mötestid' : soTid(k.tid)?.namn || '';
  const datum = s => s ? soTillD(s) : null;

  const sorterade = [...p.kort].sort((a, b) => (soKortDatum(a) || '9').localeCompare(soKortDatum(b) || '9'));
  const moten = [['Vecka', 'Datum', 'Dag', 'Mötestid', 'Tid', 'Mötesnamn', 'Block', 'Innehåll', 'Status', 'Kommentar'],
    ...sorterade.map(k => {
      const d = soKortDatum(k), t = soTid(k.tid);
      return [d ? `V${soVecka(d)}` : '', datum(d), d ? SO_DAGAR[(soTillD(d).getUTCDay() + 6) % 7 + 1] : '', tidnamn(k) || 'Ej schemalagt',
        soTidText(t), `${p.namnprefix}${k.namn}`, blocknamn(k), k.innehall, k.status, k.kommentar];
    })];

  const vy = [['Mötestid', ...V.map(v => `V${soVecka(v)} (${soDm(v)})`)],
    ['Händelser', ...V.map(v => p.handelser[v] || '')],
    ...p.mottider.map(t => [`${t.namn} ${soTidText(t)}`.trim(), ...V.map(v => p.kort.filter(k => k.tid === t.id && k.vecka === v).map(k => soEtikett(k).replace('\n', ' ')).join('\n'))]),
    ['Utanför mötestid', ...V.map(v => p.kort.filter(k => k.tid === SO_UTANFOR && k.vecka === v).map(k => soEtikett(k).replace('\n', ' ')).join('\n'))],
    ...p.block.map(b => [`Leveranser ${b.namn}`, ...V.map(v => p.leveranser.filter(l => l.block === b.id && l.datum && soMandag(l.datum) === v).map(l => `◆ ${l.disciplin} ${soDm(l.datum)}`).join('\n'))])];

  const lev = [['Block', 'Disciplin', 'Vecka', 'Leveransdatum', 'Status'],
    ...[...p.leveranser].sort((a, b) => (a.datum || '9').localeCompare(b.datum || '9'))
      .map(l => [soBlock(l.block)?.namn || l.block, l.disciplin, l.datum ? `V${soVecka(l.datum)}` : '', datum(l.datum), l.status])];

  const blad = (aoa, bredder) => {
    const b = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'yyyy-mm-dd' });
    b['!cols'] = bredder.map(wch => ({ wch }));
    return b;
  };
  const bok = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(bok, blad(moten, [7, 11, 5, 16, 12, 44, 14, 40, 11, 40]), 'Möten');
  XLSX.utils.book_append_sheet(bok, blad(vy, [24, ...V.map(() => 16)]), 'Veckovy');
  XLSX.utils.book_append_sheet(bok, blad(lev, [10, 22, 7, 13, 22]), 'Leveranser');
  const projekt = _currentProject?.attributes?.name || '';
  XLSX.writeFile(bok, `${`Samordningsplan ${projekt} ${vkKortDatum(new Date().toISOString())}`.replace(/[\\/:*?"<>|]/g, '').trim()}.xlsx`);
}
