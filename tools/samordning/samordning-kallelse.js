// samordning-kallelse.js — fliken Samordning: möteslänk och deltagare per
// mötesserie, kallelse till Outlook för ett enskilt möte och veckolistan.
//
// En mötesserie är ett block: blockets möten har samma Teams-länk och samma
// deltagare. Länk och deltagare anges en gång (på ett kort eller under
// Inställningar) och gäller sedan blockets alla kort. Möten med flera block
// (hybridmöten) har egen länk och egna deltagare på kortet.
//
// Deltagarna klistras in från den senaste Outlook-kallelsen och sparas i
// planfilen i projektet, aldrig i koden.

// Var länk och deltagare för kortet ändras: blocket, eller kortet självt.
function soSerie(k) {
  return k.block.length === 1 ? soBlock(k.block[0]) || k : k;
}

// Mötestiden kan också ha en serie (till exempel en allmän onsdagskallelse).
// Den gäller för kort vars block inte har någon egen.
function soTidSerie(k) {
  return k.tid && k.tid !== SO_UTANFOR ? soTid(k.tid) : null;
}

function soKortLank(k) {
  const l = (soSerie(k).lank || soTidSerie(k)?.lank || '').trim();
  return /^https?:\/\//i.test(l) ? l : '';
}

function soKortDeltagare(k) {
  return soDeltagare(soSerie(k).deltagare || soTidSerie(k)?.deltagare || '');
}

// "Namn Efternamn <namn@foretag.se>; annan@foretag.se" → [{ namn, mejl }].
function soDeltagare(text) {
  const ut = [], sett = new Set();
  const re = /(?:"?([^";,<>\n]*?)"?\s*<)?([A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>?/g;
  for (const m of String(text || '').matchAll(re)) {
    const mejl = m[2], nyckel = mejl.toLowerCase();
    if (sett.has(nyckel)) continue;
    sett.add(nyckel);
    ut.push({ namn: (m[1] || '').trim(), mejl });
  }
  return ut;
}

function soAndraSerie(falt, varde) {
  const k = soValtKort();
  if (!k) return;
  if (!_so.angraFalt) { soSnap(); _so.angraFalt = true; }
  soSerie(k)[falt] = varde;
  soAndrat();
  soRitaPlan();
  const n = document.getElementById('so-delt-antal');
  if (n && falt === 'deltagare') n.textContent = soAntalText(soDeltagare(varde).length);
}

const soAntalText = n => n ? `${n} deltagare` : 'inga deltagare';

// ── Tider ─────────────────────────────────────────────────────────────────────

// Svensk lokal tid → UTC. Prövar vintertid och sommartid och tar den som
// stämmer när den skrivs ut i Stockholms tidszon.
function soStockholmUtc(datum, hhmm) {
  const [y, m, d] = datum.split('-').map(Number), [h, min] = hhmm.split(':').map(Number);
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  for (const off of [1, 2]) {
    const u = new Date(Date.UTC(y, m - 1, d, h - off, min));
    if (fmt.format(u) === `${soPad(h)}:${soPad(min)}`) return u;
  }
  return new Date(Date.UTC(y, m - 1, d, h - 1, min));
}

// Mötets start och slut som UTC, eller ett felmeddelande.
function soMotesTid(k) {
  if (!k.tid || k.tid === SO_UTANFOR || !k.vecka) return { fel: 'Kortet ligger inte på en mötestid.' };
  const t = soTid(k.tid), d = soKortDatum(k);
  if (!t?.start || !t?.slut) return { fel: `${t?.namn || 'Mötestiden'} saknar klockslag. Ange start och slut under Inställningar.` };
  return { start: soStockholmUtc(d, t.start), slut: soStockholmUtc(d, t.slut) };
}

const soIcsTid = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

// ── Kallelse ──────────────────────────────────────────────────────────────────

function soMotesRubrik(k) {
  return `${_so.plan.namnprefix || ''}${k.namn || soAutoNamn(k.block)}`.trim();
}

function soMotesText(k) {
  const lank = soKortLank(k);
  return [k.innehall, lank ? `Anslut till mötet: ${lank}` : ''].filter(Boolean).join('\n\n');
}

function soKallelseIcs() {
  const k = soValtKort();
  if (!k) return;
  const tid = soMotesTid(k);
  if (tid.fel) return vkToast(tid.fel, 'red');
  // Rader i iCalendar escapas och viks vid 74 tecken.
  const esc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const vik = rad => rad.length <= 74 ? rad : rad.match(/.{1,73}/g).join('\r\n ');
  const lank = soKortLank(k);
  const rader = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BIM Engine//Forma Console Samordning//SV',
    'BEGIN:VEVENT', `UID:${k.id}-${k.vecka}@forma-console`, `DTSTAMP:${soIcsTid(new Date())}`,
    `DTSTART:${soIcsTid(tid.start)}`, `DTEND:${soIcsTid(tid.slut)}`,
    `SUMMARY:${esc(soMotesRubrik(k))}`,
    lank ? `LOCATION:${esc(lank)}` : 'LOCATION:Microsoft Teams',
    soMotesText(k) ? `DESCRIPTION:${esc(soMotesText(k))}` : '',
    ...soKortDeltagare(k).map(d => `ATTENDEE;${d.namn ? `CN="${d.namn.replace(/"/g, '')}";` : ''}ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:${d.mejl}`),
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean).map(vik);
  const blob = new Blob([rader.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${soMotesRubrik(k)} ${soKortDatum(k)}.ics`.replace(/[\\/:*?"<>|]/g, '');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Ny kallelse i Outlook på webben med tid, rubrik, länk och deltagare ifyllda.
function soKallelseOutlook() {
  const k = soValtKort();
  if (!k) return;
  const tid = soMotesTid(k);
  if (tid.fel) return vkToast(tid.fel, 'red');
  const q = new URLSearchParams({
    subject: soMotesRubrik(k), startdt: tid.start.toISOString(), enddt: tid.slut.toISOString(),
    body: soMotesText(k), to: soKortDeltagare(k).map(d => d.mejl).join(','),
  });
  window.open(`https://outlook.office.com/calendar/deeplink/compose?${q}`, '_blank', 'noopener');
}

async function soKopieraDeltagare() {
  const k = soValtKort();
  const d = k ? soKortDeltagare(k) : [];
  if (!d.length) return vkToast('Inga deltagare att kopiera.', 'red');
  try {
    await navigator.clipboard.writeText(d.map(x => x.namn ? `${x.namn} <${x.mejl}>` : x.mejl).join('; '));
    vkToast(`Kopierade ${d.length} deltagare. Klistra in i Till-fältet i Outlook.`);
  } catch {
    vkToast('Kunde inte kopiera till urklipp.', 'red');
  }
}

// Avsnittet i kortpanelen.
function soKallelseHtml(k) {
  const ruta = 'w-full border border-ads-border rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-ads-blue';
  const knapp = 'text-xs border border-ads-border rounded px-2 py-1 hover:bg-ads-gray';
  const s = soSerie(k), lank = soKortLank(k), delt = soKortDeltagare(k), ts = soTidSerie(k);
  const arvt = !s.lank && !s.deltagare && (ts?.lank || ts?.deltagare);
  const galler = k.block.length === 1 ? `gäller alla möten för ${soEsc(s.namn)}` : k.block.length ? 'gäller bara det här mötet' : 'välj block först';
  const kanBoka = k.tid && k.tid !== SO_UTANFOR && k.vecka;
  return `
    <details class="border-t border-ads-border pt-2" ${_so.oppenKallelse ? 'open' : ''} ontoggle="_so.oppenKallelse = this.open">
      <summary class="text-[11px] text-ads-muted cursor-pointer select-none">
        Möteslänk och kallelse ${lank ? '· länk finns' : ''} · ${soAntalText(delt.length)}</summary>
      <div class="space-y-2 mt-2">
        ${arvt ? `<p class="text-[11px] text-ads-muted">Länk och deltagare kommer från mötestiden ${soEsc(ts.namn)}. Fyll i nedan för en egen serie.</p>` : ''}
        ${lank ? `<a href="${soEsc(lank)}" target="_blank" rel="noopener" class="inline-block text-xs rounded px-2 py-1 bg-ads-blue text-white hover:bg-ads-blue-dark">Anslut till mötet ↗</a>` : ''}
        <div><label class="block text-[11px] text-ads-muted mb-0.5">Möteslänk (${galler})</label>
          <input class="${ruta}" value="${soEsc(s.lank || '')}" placeholder="https://teams.microsoft.com/…" ${k.block.length ? '' : 'disabled'}
                 oninput="soAndraSerie('lank', this.value)"></div>
        <div><label class="block text-[11px] text-ads-muted mb-0.5">Deltagare (${galler}) · <span id="so-delt-antal">${soAntalText(delt.length)}</span></label>
          <textarea class="${ruta}" rows="2" placeholder="Klistra in mottagarna från den senaste kallelsen" ${k.block.length ? '' : 'disabled'}
                    oninput="soAndraSerie('deltagare', this.value)">${soEsc(s.deltagare || '')}</textarea></div>
        ${kanBoka ? `<div class="flex flex-wrap gap-1">
          <button onclick="soKallelseOutlook()" class="${knapp}" title="Öppnar en ny kallelse i Outlook på webben">Ny kallelse i Outlook</button>
          <button onclick="soKallelseIcs()" class="${knapp}" title="Kalenderfil som öppnas i Outlook">Ladda ner .ics</button>
          <button onclick="soKopieraDeltagare()" class="${knapp}">Kopiera deltagare</button>
        </div>` : ''}
      </div>
    </details>`;
}

// ── Import av mötesserier ─────────────────────────────────────────────────────
// En JSON-fil med länk och deltagare per block (nyckel = blockets id) och per
// mötestid (nyckel = mötestidens namn):
// { "block": { "A": { "lank": "...", "deltagare": "..." } }, "mottider": { "Ons em": { ... } } }

function soValjSerier() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.json';
  inp.onchange = async () => {
    const fil = inp.files[0];
    if (!fil) return;
    try {
      soImporteraSerier(JSON.parse(await fil.text()));
    } catch (err) {
      vkToast(`Kunde inte läsa filen: ${vkFelText(err)}`, 'red');
    }
  };
  inp.click();
}

function soImporteraSerier(data) {
  const p = _so.plan, traff = [], saknas = [];
  soSnap();
  for (const [id, v] of Object.entries(data?.block || {})) {
    const b = p.block.find(x => x.id === id);
    if (!b) { saknas.push(`block ${id}`); continue; }
    if (v.lank !== undefined) b.lank = String(v.lank);
    if (v.deltagare !== undefined) b.deltagare = String(v.deltagare);
    traff.push(b.namn);
  }
  for (const [namn, v] of Object.entries(data?.mottider || {})) {
    const t = p.mottider.find(x => x.namn === namn);
    if (!t) { saknas.push(`mötestiden ${namn}`); continue; }
    if (v.lank !== undefined) t.lank = String(v.lank);
    if (v.deltagare !== undefined) t.deltagare = String(v.deltagare);
    traff.push(t.namn);
  }
  if (!traff.length) { _so.angra.pop(); return vkToast('Inget i filen matchade planens block eller mötestider.', 'red'); }
  soAndrat();
  soRitaInstallningar();
  vkToast(`Länk och deltagare inlästa för ${traff.join(', ')}.${saknas.length ? ` Hittades inte: ${saknas.join(', ')}.` : ''} Spara för att behålla.`);
}

// ── Veckolistan ───────────────────────────────────────────────────────────────
// Den här och nästa vecka som en lista att klistra in i Teams eller skriva ut.

function soVeckolista(start) {
  _so.lista = start === null ? null : { start: start || soMandag(soIdag()) };
  soRitaVeckolista();
}

function soVeckolistaData(start) {
  const p = _so.plan;
  return [start, soDagar(start, 7)].map(v => ({
    v,
    handelse: p.handelser[v] || '', anteckning: p.anteckningar[v] || '',
    moten: p.kort.filter(k => k.vecka === v && k.tid && k.tid !== SO_UTANFOR)
      .map(k => ({ k, d: soKortDatum(k), t: soTid(k.tid) }))
      .sort((a, b) => `${a.d}${a.t?.start || ''}`.localeCompare(`${b.d}${b.t?.start || ''}`)),
    utanfor: p.kort.filter(k => k.vecka === v && k.tid === SO_UTANFOR),
    lev: p.leveranser.filter(l => l.datum && soMandag(l.datum) === v && !/^utgår/i.test(l.status || ''))
      .sort((a, b) => a.datum.localeCompare(b.datum)),
  }));
}

function soDagText(d) {
  return `${SO_DAGAR[(soTillD(d).getUTCDay() + 6) % 7 + 1]} ${soDm(d)}`;
}

function soVeckolistaText(start) {
  const rader = [];
  for (const w of soVeckolistaData(start)) {
    rader.push(`Vecka ${soVecka(w.v)} (${soDm(w.v)}–${soDm(soDagar(w.v, 4))})${w.handelse ? ` – ${w.handelse}` : ''}`);
    if (w.anteckning) rader.push(w.anteckning);
    if (!w.moten.length) rader.push('  Inga möten');
    for (const { k, d, t } of w.moten) {
      rader.push(`  ${soDagText(d)} ${soTidText(t)}  ${k.namn || soAutoNamn(k.block)}${k.innehall ? ` – ${k.innehall}` : ''}${k.status === 'Förslag' ? ' (förslag)' : ''}`);
      if (soKortLank(k)) rader.push(`    ${soKortLank(k)}`);
    }
    for (const k of w.utanfor) rader.push(`  Utanför mötestid: ${k.namn || soAutoNamn(k.block)}${k.innehall ? ` – ${k.innehall}` : ''}`);
    for (const l of w.lev) rader.push(`  Leverans ${soBlock(l.block)?.namn || l.block} ${l.disciplin} ${soDm(l.datum)}${l.status ? ` (${l.status})` : ''}`);
    rader.push('');
  }
  return rader.join('\n').trim();
}

function soVeckolistaHtml(start, utskrift = false) {
  return soVeckolistaData(start).map(w => `
    <section style="margin-bottom:18px">
      <h3 style="font-size:15px;font-weight:600;margin:0 0 2px">Vecka ${soVecka(w.v)}
        <span style="font-weight:400;color:#757575;font-size:13px">${soDm(w.v)}–${soDm(soDagar(w.v, 4))}${w.handelse ? ` · ${soEsc(w.handelse)}` : ''}</span></h3>
      ${w.anteckning ? `<p style="margin:0 0 4px;color:#a00;font-style:italic;font-size:13px">${soEsc(w.anteckning)}</p>` : ''}
      <table style="border-collapse:collapse;width:100%;font-size:13px">
        ${w.moten.map(({ k, d, t }) => {
          const f = soFarg(k), lank = soKortLank(k);
          return `<tr style="border-top:1px solid #eee">
            <td style="padding:4px 8px 4px 0;white-space:nowrap;width:1%">${soDagText(d)}</td>
            <td style="padding:4px 8px 4px 0;white-space:nowrap;width:1%;color:#757575">${soEsc(soTidText(t))}</td>
            <td style="padding:4px 8px 4px 0"><span style="background:${f.fyll};color:${f.text};font-weight:600;border-radius:3px;padding:1px 5px">${soEsc(k.namn || soAutoNamn(k.block))}</span>
              ${k.innehall ? `<span style="color:#444"> ${soEsc(k.innehall)}</span>` : ''}${k.status === 'Förslag' ? ' <i style="color:#999">förslag</i>' : ''}</td>
            <td style="padding:4px 0;text-align:right;white-space:nowrap">${lank && !utskrift ? `<a href="${soEsc(lank)}" target="_blank" rel="noopener" style="color:#0696D7">Anslut ↗</a>` : ''}</td>
          </tr>`;
        }).join('') || `<tr><td style="color:#999;padding:4px 0">Inga möten</td></tr>`}
      </table>
      ${w.utanfor.length ? `<p style="margin:4px 0 0;font-size:12.5px"><b>Utanför mötestid:</b> ${w.utanfor.map(k => soEsc(`${k.namn || soAutoNamn(k.block)}${k.innehall ? ` (${k.innehall})` : ''}`)).join(', ')}</p>` : ''}
      ${w.lev.length ? `<p style="margin:4px 0 0;font-size:12.5px"><b>Leveranser:</b> ${w.lev.map(l => soEsc(`◆ ${soBlock(l.block)?.namn || l.block} ${l.disciplin} ${soDm(l.datum)}${l.status ? ` (${l.status})` : ''}`)).join(' · ')}</p>` : ''}
    </section>`).join('');
}

function soRitaVeckolista() {
  const el = document.getElementById('so-lista');
  if (!el) return;
  const l = _so.lista;
  if (!l) { el.innerHTML = ''; return; }
  const knapp = 'text-sm rounded px-3 py-1.5 border border-ads-border bg-white hover:bg-ads-gray';
  el.innerHTML = `
    <div class="fixed inset-0 z-50 bg-black/30 flex items-start justify-center p-8 overflow-auto" onclick="if (event.target === this) soVeckolista(null)">
      <div class="bg-white rounded shadow-xl w-full max-w-2xl">
        <div class="flex items-center gap-2 px-5 py-3 border-b border-ads-border">
          <button onclick="soVeckolista(soDagar('${l.start}', -7))" class="${knapp}" title="Veckan före">‹</button>
          <h2 class="text-sm font-semibold text-ads-text">Veckolista V${soVecka(l.start)}–V${soVecka(soDagar(l.start, 7))}</h2>
          <button onclick="soVeckolista(soDagar('${l.start}', 7))" class="${knapp} mr-auto" title="Veckan efter">›</button>
          <button onclick="soKopieraVeckolista()" class="${knapp}">Kopiera text</button>
          <button onclick="soSkrivUtVeckolista()" class="${knapp}">Skriv ut</button>
          <button onclick="soVeckolista(null)" class="text-ads-muted px-2 text-lg leading-none" title="Stäng">×</button>
        </div>
        <div class="px-5 py-4">${soVeckolistaHtml(l.start)}</div>
      </div>
    </div>`;
}

async function soKopieraVeckolista() {
  try {
    await navigator.clipboard.writeText(soVeckolistaText(_so.lista.start));
    vkToast('Veckolistan är kopierad.');
  } catch {
    vkToast('Kunde inte kopiera till urklipp.', 'red');
  }
}

function soSkrivUtVeckolista() {
  const s = _so.lista.start, projekt = _currentProject?.attributes?.name || '';
  const w = window.open('', '_blank');
  if (!w) return vkToast('Webbläsaren stoppade utskriftsfönstret.', 'red');
  w.document.write(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>Samordning V${soVecka(s)}–V${soVecka(soDagar(s, 7))}</title>
    <style>body{font-family:Segoe UI,Arial,sans-serif;margin:24px;color:#222}@media print{body{margin:0}}
    *{-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>
    <h2 style="font-size:17px;margin:0 0 14px">Samordningsmöten ${soEsc(projekt)}</h2>${soVeckolistaHtml(s, true)}</body></html>`);
  w.document.close();
  w.focus();
  w.print();
}
