// samordning-installningar.js — fliken Samordning: mötestider, block,
// leveranser och vilka veckor som visas.
//
// Allt här är en del av planen och sparas med den (Spara i verktygsraden).
// Fälten ändrar planen direkt; listorna ritas om först när en rad läggs till
// eller tas bort, så att markören stannar kvar där man skriver.

function soInstallningarHtml() {
  const p = _so.plan;
  const ruta = 'border border-ads-border rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-ads-blue';
  const knapp = 'text-xs border border-ads-border rounded px-2 py-1 bg-white hover:bg-ads-gray';
  const kort = (rubrik, hjalp, innehall) => `
    <section class="bg-white border border-ads-border rounded p-4">
      <h3 class="text-sm font-semibold text-ads-text">${rubrik}</h3>
      <p class="text-xs text-ads-muted mb-3">${hjalp}</p>${innehall}
    </section>`;
  const radera = (lista, i) => `<button onclick="soTaBortRad('${lista}',${i})" class="text-xs text-ads-muted hover:text-red-600" title="Ta bort">✕</button>`;

  const tider = p.mottider.map((t, i) => `
    <tr>
      <td class="pr-2 py-1"><input class="${ruta} w-36" value="${soEsc(t.namn)}" oninput="soAndraRad('mottider',${i},'namn',this.value)"></td>
      <td class="pr-2"><select class="${ruta}" onchange="soAndraRad('mottider',${i},'dag',Number(this.value))">
        ${[1, 2, 3, 4, 5].map(d => `<option value="${d}" ${t.dag === d ? 'selected' : ''}>${SO_DAGAR[d]}</option>`).join('')}</select></td>
      <td class="pr-2"><input type="time" class="${ruta}" value="${soEsc(t.start)}" onchange="soAndraRad('mottider',${i},'start',this.value)"></td>
      <td class="pr-2"><input type="time" class="${ruta}" value="${soEsc(t.slut)}" onchange="soAndraRad('mottider',${i},'slut',this.value)"></td>
      <td class="pr-2 whitespace-nowrap">
        <button onclick="soFlyttaTid(${i},-1)" class="${knapp}" ${i ? '' : 'disabled'} title="Flytta upp">↑</button>
        <button onclick="soFlyttaTid(${i},1)" class="${knapp}" ${i < p.mottider.length - 1 ? '' : 'disabled'} title="Flytta ned">↓</button></td>
      <td class="text-xs text-ads-muted pr-2">${p.kort.filter(k => k.tid === t.id).length} möten</td>
      <td>${radera('mottider', i)}</td>
    </tr>
    <tr class="border-b border-ads-border">
      <td colspan="7" class="pb-2">
        <div class="grid grid-cols-[1fr_1fr] gap-2">
          <input class="${ruta}" value="${soEsc(t.lank)}" placeholder="Möteslänk för en allmän serie på tiden (valfritt)" oninput="soAndraRad('mottider',${i},'lank',this.value)">
          <textarea class="${ruta}" rows="1" placeholder="Deltagare i den allmänna serien (valfritt)"
                    oninput="soAndraRad('mottider',${i},'deltagare',this.value)">${soEsc(t.deltagare)}</textarea>
        </div></td>
    </tr>`).join('');

  const block = p.block.map((b, i) => `
    <tr>
      <td class="pr-2 py-1"><input class="${ruta} w-36" value="${soEsc(b.namn)}" oninput="soAndraRad('block',${i},'namn',this.value)"></td>
      <td class="pr-2"><label class="text-xs text-ads-muted flex items-center gap-1">Text <input type="color" value="${b.text}" onchange="soAndraRad('block',${i},'text',this.value,true)"></label></td>
      <td class="pr-2"><label class="text-xs text-ads-muted flex items-center gap-1">Bakgrund <input type="color" value="${b.fyll}" onchange="soAndraRad('block',${i},'fyll',this.value,true)"></label></td>
      <td class="pr-2"><span class="text-xs font-semibold rounded px-2 py-0.5" style="background:${b.fyll};color:${b.text}">${soEsc(b.namn)}</span></td>
      <td class="text-xs text-ads-muted pr-2">${p.kort.filter(k => k.block.includes(b.id)).length} möten</td>
      <td>${radera('block', i)}</td>
    </tr>
    <tr class="border-b border-ads-border">
      <td colspan="6" class="pb-2">
        <div class="grid grid-cols-[1fr_1fr] gap-2">
          <input class="${ruta}" value="${soEsc(b.lank)}" placeholder="Möteslänk (Teams)" oninput="soAndraRad('block',${i},'lank',this.value)">
          <textarea class="${ruta}" rows="1" placeholder="Deltagare – klistra in från senaste kallelsen"
                    oninput="soAndraRad('block',${i},'deltagare',this.value)">${soEsc(b.deltagare)}</textarea>
        </div></td>
    </tr>`).join('');

  const lev = p.leveranser.map((l, i) => `
    <tr>
      <td class="pr-2 py-1"><select class="${ruta}" onchange="soAndraRad('leveranser',${i},'block',this.value)">
        ${p.block.map(b => `<option value="${b.id}" ${l.block === b.id ? 'selected' : ''}>${soEsc(b.namn)}</option>`).join('')}</select></td>
      <td class="pr-2"><input class="${ruta} w-44" value="${soEsc(l.disciplin)}" placeholder="El" oninput="soAndraRad('leveranser',${i},'disciplin',this.value)"></td>
      <td class="pr-2"><input type="date" class="${ruta}" value="${l.datum || ''}" onchange="soAndraRad('leveranser',${i},'datum',this.value || null)"></td>
      <td class="pr-2"><input class="${ruta} w-44" value="${soEsc(l.status)}" list="so-levstatus" oninput="soAndraRad('leveranser',${i},'status',this.value)"></td>
      <td>${radera('leveranser', i)}</td>
    </tr>`).join('');

  return `
    <div class="max-w-5xl p-6 space-y-4">
      ${kort('Mötestider', 'Raderna i rutnätet. Flera tider kan ligga parallellt samma dag. Tas en tid bort hamnar dess möten på hyllan. Länk och deltagare på en mötestid gäller för kort vars block saknar egna.', `
        <table><thead><tr class="text-[11px] text-ads-muted text-left"><th>Namn</th><th>Dag</th><th>Start</th><th>Slut</th><th colspan="3"></th></tr></thead>
        <tbody>${tider}</tbody></table>
        <button onclick="soLaggTill('mottider')" class="${knapp} mt-2">+ Lägg till mötestid</button>`)}
      ${kort('Block', 'Blockens namn, färger och mötesserie: Teams-länken och deltagarna som gäller för blockets alla möten. Tas ett block bort försvinner det från korten och dess leveranser tas bort.', `
        <table><tbody>${block}</tbody></table>
        <button onclick="soLaggTill('block')" class="${knapp} mt-2">+ Lägg till block</button>`)}
      ${kort('Leveranser', 'Visas som ◆ under rutnätet. Status Levererad visas grå, Utgår döljs och Accepterat undantag får röd ram.', `
        <datalist id="so-levstatus"><option>Levererad</option><option>Utgår</option><option>Accepterat undantag</option><option>Datum saknas</option></datalist>
        <table><thead><tr class="text-[11px] text-ads-muted text-left"><th>Block</th><th>Disciplin</th><th>Datum</th><th>Status</th><th></th></tr></thead>
        <tbody>${lev}</tbody></table>
        <button onclick="soLaggTill('leveranser')" class="${knapp} mt-2" ${p.block.length ? '' : 'disabled'}>+ Lägg till leverans</button>`)}
      ${kort('Veckor och namn', 'Tomma datum: rutnätet går från första mötet till sista mötet eller leveransen.', `
        <div class="flex flex-wrap gap-4 items-end text-sm">
          <label class="text-xs text-ads-muted">Från vecka med<br><input type="date" class="${ruta}" value="${p.veckor.fran || ''}" onchange="soAndraVeckor('fran',this.value)"></label>
          <label class="text-xs text-ads-muted">Till vecka med<br><input type="date" class="${ruta}" value="${p.veckor.till || ''}" onchange="soAndraVeckor('till',this.value)"></label>
          <label class="text-xs text-ads-muted">Prefix för mötesnamn i Excel-exporten<br>
            <input class="${ruta} w-72" value="${soEsc(p.namnprefix)}" placeholder="Projekt - BIM Samordning " oninput="soSnapEn(); _so.plan.namnprefix = this.value; soAndrat()"></label>
        </div>`)}
      ${kort('Importera', 'Ersätter möten, leveranser, händelser och anteckningar med innehållet i en Excel-fil från den fristående samordningsplaneraren. Mötestider och befintliga block behålls. Ångra fungerar.', `
        <button onclick="soValjExcel()" class="${knapp}">Importera från Excel…</button>`)}
      ${kort('Importera mötesserier', 'Läser in Teams-länk och deltagare per block och mötestid från en JSON-fil. Övrigt i planen ändras inte. Ångra fungerar.', `
        <button onclick="soValjSerier()" class="${knapp}">Importera länkar och deltagare…</button>`)}
    </div>`;
}

// En ögonblicksbild per fält och besök, inte en per tangenttryckning.
function soSnapEn() {
  if (_so.angraFalt) return;
  soSnap();
  _so.angraFalt = true;
}

function soAndraRad(lista, i, falt, varde, ritaOm = false) {
  const rad = _so.plan[lista][i];
  if (!rad) return;
  soSnapEn();
  rad[falt] = varde;
  soAndrat();
  if (ritaOm) soRitaInstallningar();
}

function soRitaInstallningar() {
  _so.angraFalt = false;
  renderSamordning();
}

function soLaggTill(lista) {
  const p = _so.plan;
  soSnap();
  if (lista === 'mottider') {
    p.mottider.push({ id: soNyttId('t'), namn: 'Ny mötestid', dag: 4, start: '10:00', slut: '12:00' });
  } else if (lista === 'block') {
    const anvanda = new Set(p.block.map(b => b.fyll));
    const [text, fyll] = SO_PALETT.find(([, f]) => !anvanda.has(f)) || SO_PALETT[p.block.length % SO_PALETT.length];
    let n = p.block.length + 1;
    while (p.block.some(b => b.id === `B${n}`)) n++;
    p.block.push({ id: `B${n}`, namn: `Block ${n}`, text, fyll });
  } else if (lista === 'leveranser') {
    p.leveranser.push({ id: soNyttId('l'), block: p.block[0]?.id || '', disciplin: '', datum: null, status: '' });
  }
  soAndrat();
  soRitaInstallningar();
}

function soTaBortRad(lista, i) {
  const p = _so.plan, rad = p[lista][i];
  if (!rad) return;
  if (lista === 'mottider') {
    const n = p.kort.filter(k => k.tid === rad.id).length;
    if (n && !confirm(`${rad.namn} har ${n} möten. De flyttas till hyllan. Fortsätta?`)) return;
    soSnap();
    p.kort.forEach(k => { if (k.tid === rad.id) { k.tid = null; k.vecka = null; } });
  } else if (lista === 'block') {
    const n = p.kort.filter(k => k.block.includes(rad.id)).length;
    if (n && !confirm(`${rad.namn} finns på ${n} möten. Blocket tas bort från dem, och blockets leveranser tas bort. Fortsätta?`)) return;
    soSnap();
    p.kort.forEach(k => { k.block = k.block.filter(b => b !== rad.id); });
    p.leveranser = p.leveranser.filter(l => l.block !== rad.id);
  } else {
    soSnap();
  }
  p[lista] = p[lista].filter(x => x !== rad);
  soAndrat();
  soRitaInstallningar();
}

function soFlyttaTid(i, steg) {
  const t = _so.plan.mottider, j = i + steg;
  if (j < 0 || j >= t.length) return;
  soSnap();
  [t[i], t[j]] = [t[j], t[i]];
  soAndrat();
  soRitaInstallningar();
}

function soAndraVeckor(falt, varde) {
  soSnap();
  _so.plan.veckor[falt] = varde ? soMandag(varde) : null;
  soAndrat();
}

