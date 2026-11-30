// samordning-logg.js — fliken Samordning: ändringsloggen, koll efter en nyare
// version av planen och passerade möten som blir genomförda.
//
// Loggen räknas fram när planen sparas: planen som den såg ut när den lästes in
// (_so.bas) jämförs med planen som sparas. Ångra och kort som dras fram och
// tillbaka ger därför inget brus, och loggen stämmer med det som faktiskt
// sparades. Raderna ligger i planfilen (plan.logg), nyaste sist.
//
// Kollen efter nyare version görs när fliken får fokus igen och en gång i
// minuten medan den syns. Har ingen osparad ändring gjorts laddas planen om
// direkt, annars visas samma ruta som vid en krock när man sparar.

const SO_LOGG_MAX = 500;

function soSattBas() {
  _so.bas = JSON.stringify(_so.plan);
}

// Kortets datum i en given plan (loggen jämför två planer).
function soKortDatumI(p, k) {
  if (!k.vecka || !k.tid) return null;
  if (k.tid === SO_UTANFOR) return soDagar(k.vecka, 4);
  const t = p.mottider.find(x => x.id === k.tid);
  return t ? soDagar(k.vecka, (t.dag || 1) - 1) : null;
}

// Bokade möten vars dag har passerat blir Genomfört. Görs när planen läses in
// och räknas inte som en ändring; det följer med nästa gång någon sparar.
function soAutoGenomfort(p) {
  const idag = soIdag();
  let n = 0;
  for (const k of p.kort) {
    const d = soKortDatumI(p, k);
    if (k.status === 'Bokat' && d && d < idag) { k.status = 'Genomfört'; n++; }
  }
  return n;
}

function soNarText(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleString('sv-SE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ── Jämförelsen ───────────────────────────────────────────────────────────────

function soPlats(p, k) {
  if (!k.tid) return 'hyllan';
  if (k.tid === SO_UTANFOR) return k.vecka ? `utanför mötestid V${soVecka(k.vecka)}` : 'utanför mötestid';
  const t = p.mottider.find(x => x.id === k.tid);
  return `V${k.vecka ? soVecka(k.vecka) : '?'} ${t?.namn || ''}`.trim();
}

function soKortNamnI(p, k) {
  return k.namn || k.block.map(id => p.block.find(b => b.id === id)?.namn || id).join(' & ') || 'kort utan block';
}

const SO_FALTNAMN = {
  block: 'block', namn: 'namn', innehall: 'innehåll', kommentar: 'kommentar', lank: 'möteslänk', deltagare: 'deltagare',
  text: 'färg', fyll: 'färg', dag: 'dag', start: 'start', slut: 'slut', disciplin: 'disciplin',
};

function soAndradeFalt(a, b, falt) {
  return [...new Set(falt.filter(f => JSON.stringify(a[f] ?? '') !== JSON.stringify(b[f] ?? '')).map(f => SO_FALTNAMN[f] || f))];
}

function soDiff(fore, efter) {
  const ut = [];
  const fK = new Map(fore.kort.map(k => [k.id, k]));
  const eK = new Map(efter.kort.map(k => [k.id, k]));

  // Nya kort. Flera nya med samma namn (Upprepa) blir en rad.
  const grupper = new Map();
  for (const k of efter.kort.filter(k => !fK.has(k.id))) {
    const n = soKortNamnI(efter, k);
    grupper.set(n, [...(grupper.get(n) || []), k]);
  }
  for (const [n, ks] of grupper) {
    if (ks.length > 2) {
      const v = ks.map(k => k.vecka).filter(Boolean).sort();
      ut.push(`Lade till ${ks.length} möten ${n}${v.length ? ` (V${soVecka(v[0])}–V${soVecka(v.at(-1))})` : ''}`);
    } else {
      ks.forEach(k => ut.push(`Lade till ${n} på ${soPlats(efter, k)}`));
    }
  }

  for (const a of fore.kort) {
    const b = eK.get(a.id), n = soKortNamnI(fore, a);
    if (!b) { ut.push(`Tog bort ${n} (${soPlats(fore, a)})`); continue; }
    const fran = soPlats(fore, a), till = soPlats(efter, b);
    if (fran !== till) ut.push(`Flyttade ${n} från ${fran} till ${till}`);
    if (a.status !== b.status) ut.push(`${soKortNamnI(efter, b)} ${till}: ${a.status} → ${b.status}`);
    const falt = soAndradeFalt(a, b, ['block', 'namn', 'innehall', 'kommentar', 'lank', 'deltagare']);
    if (falt.length) ut.push(`Ändrade ${falt.join(', ')} på ${soKortNamnI(efter, b)} ${till}`);
  }

  for (const [falt, ord] of [['handelser', 'Händelse'], ['anteckningar', 'Anteckning']]) {
    for (const v of [...new Set([...Object.keys(fore[falt]), ...Object.keys(efter[falt])])].sort()) {
      if (fore[falt][v] === efter[falt][v]) continue;
      ut.push(efter[falt][v] ? `${ord} V${soVecka(v)}: ”${efter[falt][v]}”` : `Tog bort ${ord.toLowerCase()}n V${soVecka(v)}`);
    }
  }

  const listor = [
    ['block', 'blocket', x => x.namn, ['namn', 'text', 'fyll', 'lank', 'deltagare']],
    ['mottider', 'mötestiden', x => x.namn, ['namn', 'dag', 'start', 'slut', 'lank', 'deltagare']],
    ['leveranser', 'leverans', x => `${efter.block.find(b => b.id === x.block)?.namn || fore.block.find(b => b.id === x.block)?.namn || x.block} ${x.disciplin}`.trim(), ['block', 'disciplin']],
  ];
  for (const [lista, ord, namn, falt] of listor) {
    const fM = new Map(fore[lista].map(x => [x.id, x])), eM = new Map(efter[lista].map(x => [x.id, x]));
    for (const x of efter[lista]) if (!fM.has(x.id)) ut.push(`Lade till ${ord} ${namn(x)}`);
    for (const a of fore[lista]) {
      const b = eM.get(a.id);
      if (!b) { ut.push(`Tog bort ${ord} ${namn(a)}`); continue; }
      const andrat = soAndradeFalt(a, b, falt);
      if (lista === 'leveranser') {
        if (a.datum !== b.datum) ut.push(`Leverans ${namn(b)}: ${a.datum ? soDm(a.datum) : 'inget datum'} → ${b.datum ? soDm(b.datum) : 'inget datum'}`);
        if (a.status !== b.status) ut.push(`Leverans ${namn(b)}: ${b.status || 'ingen status'}`);
      }
      if (andrat.length) ut.push(`Ändrade ${andrat.join(', ')} på ${ord} ${namn(b)}`);
    }
  }
  const ordning = p => p.mottider.map(t => t.id).filter(id => fore.mottider.some(t => t.id === id) && efter.mottider.some(t => t.id === id)).join();
  if (ordning(fore) !== ordning(efter)) ut.push('Ändrade ordningen på mötestiderna');
  if (JSON.stringify(fore.veckor) !== JSON.stringify(efter.veckor)) ut.push('Ändrade vilka veckor som visas');
  if (fore.namnprefix !== efter.namnprefix) ut.push('Ändrade prefixet för mötesnamn');
  return ut;
}

// Raderna som skrivs i loggen vid nästa sparning.
function soLoggRader() {
  if (_so.loggNotis) return [_so.loggNotis];
  const fore = _so.bas ? soNormalisera(JSON.parse(_so.bas)) : soTomPlan();
  return soDiff(fore, _so.plan);
}

// ── Loggen i sidopanelen ──────────────────────────────────────────────────────

function soVisaLogg() {
  _so.visaLogg = !_so.visaLogg;
  soRitaVerktyg();
  soRitaLogg();
}

function soRitaLogg() {
  const el = document.getElementById('so-logg');
  if (!el) return;
  if (!_so.visaLogg) { el.innerHTML = ''; return; }
  const osparat = _so.osparat ? soLoggRader() : [];
  // Rader som sparades samtidigt av samma person visas under en rubrik.
  const grupper = [];
  for (const r of [...(_so.plan.logg || [])].reverse()) {
    const g = grupper.at(-1);
    if (g && g.tid === r.tid && g.av === r.av) g.rader.push(r.text);
    else grupper.push({ tid: r.tid, av: r.av, rader: [r.text] });
  }
  const lista = rader => `<ul class="list-disc pl-4 space-y-0.5">${rader.map(t => `<li>${soEsc(t)}</li>`).join('')}</ul>`;
  el.innerHTML = `
    <div class="bg-white border border-ads-border rounded p-3 text-xs">
      <div class="flex items-center mb-2">
        <p class="font-semibold text-ads-text mr-auto">Ändringslogg</p>
        <button onclick="soVisaLogg()" class="text-ads-muted hover:underline">Stäng</button>
      </div>
      ${osparat.length ? `<div class="mb-3 rounded bg-amber-50 border border-amber-200 p-2">
        <p class="font-semibold text-amber-800 mb-1">Sparas med nästa Spara</p>${lista(osparat)}</div>` : ''}
      ${grupper.length ? grupper.slice(0, 80).map(g => `
        <div class="mb-2">
          <p class="text-ads-muted">${soEsc(soNarText(g.tid))}${g.av ? ` · ${soEsc(g.av)}` : ''}</p>${lista(g.rader)}
        </div>`).join('') : `<p class="text-ads-muted">Inget sparat i loggen än. Ändringar loggas när planen sparas.</p>`}
    </div>`;
}

// ── Nyare version i ACC ───────────────────────────────────────────────────────

let _soSenastKoll = 0;

async function soKollaNyare() {
  if (!document.getElementById('so-root') || !_so?.laddad || !_so.fil.itemId || _so.sparar || _so.kollar || _so.konflikt) return;
  if (Date.now() - _soSenastKoll < 15000) return;
  _soSenastKoll = Date.now();
  _so.kollar = true;
  const projektId = _currentProject.id, itemId = _so.fil.itemId;
  try {
    const tip = await getItemTip(projektId, itemId);
    if (_currentProject?.id !== projektId || _so.fil.itemId !== itemId) return;
    if (!tip?.id || !_so.fil.versionId || tip.id === _so.fil.versionId) return;
    const vem = tip.attributes?.lastModifiedUserName || 'Någon';
    const nar = tip.attributes?.lastModifiedTime ? soNarText(tip.attributes.lastModifiedTime) : '';
    if (_so.osparat) {
      _so.konflikt = { text: `${vem} har sparat planen ${nar} medan du har osparade ändringar.` };
      soRitaVerktyg();
    } else {
      await soUppdatera(projektId, itemId, tip);
      vkToast(`Planen uppdaterades: ${vem} sparade ${nar}.`);
    }
  } catch {
    // Tyst: kollen görs igen vid nästa fokus. Sparning kollar alltid själv.
  } finally {
    _so.kollar = false;
  }
}

// Läser in en ny version av filen utan att tappa vy, markering och scrollläge.
async function soUppdatera(projektId, itemId, tip) {
  const text = await readTextFile(projektId, itemId);
  if (_currentProject?.id !== projektId || _so.osparat) return;
  const data = JSON.parse(text);
  const plan = soNormalisera(data);
  soAutoGenomfort(plan);
  Object.assign(_so, {
    plan, angra: [], konflikt: null, loggNotis: null,
    fil: { ..._so.fil, versionId: tip.id, andrad: data.sparad || tip.attributes?.lastModifiedTime || null,
           andradAv: data.sparadAv || tip.attributes?.lastModifiedUserName || null },
  });
  if (_so.valt && !plan.kort.some(k => k.id === _so.valt)) _so.valt = null;
  soSattBas();
  if (_so.vy === 'plan') { soRitaVerktyg(); soRitaPlan(); soRitaRedigera(); soRitaLogg(); }
  else renderSamordning();
}

window.addEventListener('focus', () => soKollaNyare());
document.addEventListener('visibilitychange', () => { if (!document.hidden) soKollaNyare(); });
setInterval(() => { if (!document.hidden) soKollaNyare(); }, 60000);
