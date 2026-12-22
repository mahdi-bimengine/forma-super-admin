const CLIENT_ID     = 'F2lSjFPEgbJyvjCS9xFOwel7EFEbs98ayGAjnnc6lVOVvmtO';
const REDIRECT_URI  = 'https://mahdi-bimengine.github.io/forma-super-admin/';
const APS_AUTH_URL  = 'https://developer.api.autodesk.com/authentication/v2/authorize';
const APS_TOKEN_URL = 'https://developer.api.autodesk.com/authentication/v2/token';
// data:write och data:create behövs för att Veckokontroll ska kunna spara sin
// logg i projektet och skapa issues. account:read behövs för att Behörigheter
// ska kunna läsa projektets medlemmar med roller och företag, och account:write
// för att Issues ska kunna lägga till och ta bort medlemmar vid onboarding och
// offboarding. Ändras listan måste alla logga in på nytt.
const SCOPES        = 'openid data:read data:write data:create account:read account:write user-profile:read';

// ── Project picker state ───────────────────────────────────────────────────────

let _hubs      = [];
let _hubIdx    = 0;
let _projCache = {};  // hubId → project[]

// ── Auth ───────────────────────────────────────────────────────────────────────

function getStoredToken() {
  return sessionStorage.getItem('aps_token');
}

function storeToken(token) {
  sessionStorage.setItem('aps_token', token);
}

function logout() {
  sessionStorage.removeItem('aps_token');
  sessionStorage.removeItem('aps_id_token');
  sessionStorage.removeItem('aps_refresh_token');
  sessionStorage.removeItem('aps_expires_at');
  // Kommentarer ur ärendena ska inte ligga kvar i webbläsaren efter utloggning.
  for (const k of Object.keys(localStorage)) if (k.startsWith('is-kommentarer:')) localStorage.removeItem(k);
  window.location.href = window.location.pathname;
}

// ── Förnyelse av inloggningen ──────────────────────────────────────────────────
// Autodesks token gäller i en timme. Med refresh token från inloggningen
// förnyas den i bakgrunden strax innan den går ut, och igen om ett anrop ändå
// får 401. Går det inte (till exempel för den som loggade in innan refresh token
// sparades) visas en ruta med "Logga in igen".

let _fornyelseTimer = null;

function sparaTokenSvar(data) {
  storeToken(data.access_token);
  if (data.refresh_token) sessionStorage.setItem('aps_refresh_token', data.refresh_token);
  if (data.expires_in)    sessionStorage.setItem('aps_expires_at', String(Date.now() + data.expires_in * 1000));
}

async function fornyaToken() {
  const refresh = sessionStorage.getItem('aps_refresh_token');
  if (!refresh) return null;
  try {
    const res = await fetch(APS_TOKEN_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body:    new URLSearchParams({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: refresh }).toString(),
    });
    if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
    const data = await res.json();
    sparaTokenSvar(data);
    setToken(data.access_token);
    schemalaggFornyelse();
    return data.access_token;
  } catch (err) {
    console.warn('[Inloggning] Kunde inte förnya:', err.message);
    // En refresh token kan bara användas en gång. Misslyckas den finns inget
    // att försöka med igen.
    sessionStorage.removeItem('aps_refresh_token');
    return null;
  }
}

function schemalaggFornyelse() {
  clearTimeout(_fornyelseTimer);
  const utgar = Number(sessionStorage.getItem('aps_expires_at'));
  if (!utgar || !sessionStorage.getItem('aps_refresh_token')) return;
  const om = Math.max(10_000, utgar - Date.now() - 5 * 60_000);
  _fornyelseTimer = setTimeout(fornyaToken, om);
}

// Anropas av api.js när ett anrop fått 401 och förnyelsen inte gick.
function inloggningUtgangen() {
  if (document.getElementById('inloggning-utgangen')) return;
  const ruta = document.createElement('div');
  ruta.id = 'inloggning-utgangen';
  ruta.className = 'fixed inset-0 z-[100] bg-black/40 flex items-center justify-center p-4';
  ruta.innerHTML = `
    <div class="bg-white rounded shadow-xl max-w-sm w-full p-6 text-center">
      <img src="logo.png" alt="BIM Engine" class="h-12 w-auto mx-auto mb-4" />
      <h3 class="font-semibold text-ads-text">Inloggningen har gått ut</h3>
      <p class="text-sm text-ads-muted mt-1.5">
        Autodesk-inloggningen gäller en begränsad tid och kunde inte förnyas automatiskt.
        Logga in igen för att fortsätta. Osparade ändringar i den här vyn försvinner.
      </p>
      <button onclick="login()" class="mt-5 w-full bg-be-charcoal hover:bg-black text-white text-sm font-medium py-2.5 rounded">
        Logga in igen</button>
    </div>`;
  document.body.appendChild(ruta);
}

function decodeIdToken(idToken) {
  if (!idToken) return {};
  try {
    const p = JSON.parse(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return {
      email: p.email || p.preferred_username || '',
      name:  p.name  || p.given_name         || '',
    };
  } catch {
    return {};
  }
}

function base64urlEncode(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

async function login() {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const verifier  = base64urlEncode(verifierBytes);
  const challenge = base64urlEncode(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  );

  localStorage.setItem('pkce_verifier', verifier);
  // Autodesk skickar alltid tillbaka till startadressen. Kom ihåg projekt och
  // flik så att de öppnas igen efter inloggningen.
  if (location.hash) sessionStorage.setItem('aps_atervand', location.hash);

  window.location.href = `${APS_AUTH_URL}?` + new URLSearchParams({
    response_type:         'code',
    client_id:             CLIENT_ID,
    redirect_uri:          REDIRECT_URI,
    scope:                 SCOPES,
    code_challenge:        challenge,
    code_challenge_method: 'S256',
  });
}

async function exchangeCodeForToken(code) {
  const verifier = localStorage.getItem('pkce_verifier');
  if (!verifier) throw new Error('PKCE verifier missing — please try signing in again.');
  localStorage.removeItem('pkce_verifier');

  const res = await fetch(APS_TOKEN_URL, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    new URLSearchParams({
      grant_type:    'authorization_code',
      client_id:     CLIENT_ID,
      code,
      redirect_uri:  REDIRECT_URI,
      code_verifier: verifier,
    }).toString(),
  });

  if (!res.ok) throw new Error(`Token exchange failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  if (data.id_token) sessionStorage.setItem('aps_id_token', data.id_token);
  sparaTokenSvar(data);
  return data.access_token;
}

async function captureTokenFromUrl() {
  const search = new URLSearchParams(window.location.search);

  const code = search.get('code');
  if (code) {
    window.history.replaceState({}, '', window.location.pathname);
    const token = await exchangeCodeForToken(code);
    storeToken(token);
    return token;
  }

  return null;
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────

async function boot() {
  const hasCode = new URLSearchParams(window.location.search).has('code');

  // Var användaren var: adressen vid omladdning, eller det som sparades innan
  // inloggningen (Autodesk skickar tillbaka utan adressens #-del).
  const atervand = sessionStorage.getItem('aps_atervand');
  sessionStorage.removeItem('aps_atervand');
  const adress = location.hash || atervand || '';

  let token;
  try {
    token = await captureTokenFromUrl();
  } catch (err) {
    showAccessDenied(err.message);
    return;
  }

  if (!hasCode) token = token || getStoredToken();

  // En sparad token som har gått ut (eller snart gör det) förnyas innan något
  // hämtas. Går det inte visas inloggningssidan; adressen finns kvar.
  if (token && !hasCode) {
    const utgar = Number(sessionStorage.getItem('aps_expires_at'));
    if (utgar && utgar - Date.now() < 60_000) {
      token = await fornyaToken();
      if (!token) sessionStorage.removeItem('aps_token');
    }
  }

  if (!token) {
    if (adress && !location.hash) history.replaceState(null, '', adress);
    document.getElementById('login-page').classList.remove('hidden');
    return;
  }

  setToken(token);
  setTokenFornyare(fornyaToken, inloggningUtgangen);
  schemalaggFornyelse();

  const profile = decodeIdToken(sessionStorage.getItem('aps_id_token'));
  showApp(profile, adress);
}

function showAccessDenied(message) {
  const page = document.getElementById('login-page');
  page.classList.remove('hidden');
  page.innerHTML = `
    <div class="bg-white rounded shadow-sm border border-ads-border w-full max-w-sm p-8 flex flex-col items-center gap-5 text-center">
      <img src="logo.png" alt="BIM Engine" class="h-14 w-auto" />
      <div>
        <div class="font-semibold text-ads-text">Access denied</div>
        <p class="text-ads-muted text-xs mt-1">${message}</p>
      </div>
      <button onclick="logout()" class="text-xs text-ads-blue hover:underline">Sign in with a different account</button>
    </div>`;
}

let _profile = {};

function showApp(profile, adress = '') {
  _profile = profile;
  document.getElementById('login-page').classList.add('hidden');
  document.getElementById('app-header').classList.remove('hidden');
  document.getElementById('sidebar').classList.add('hidden');

  const email = profile?.email || '';
  document.getElementById('user-label').textContent = email;

  oppnaAdress(adress, 'ersatt');
}

// ── Project picker ─────────────────────────────────────────────────────────────

async function showProjectPicker(meddelande = null, historik = 'push') {
  document.getElementById('sidebar').classList.add('hidden');
  skrivAdress(kontoAdress(), historik);

  document.getElementById('main-content').innerHTML = `
    <div class="max-w-5xl mx-auto px-6 py-8">

      ${meddelande ? `
      <div class="mb-6 rounded border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
        ${escapeHtmlApp(meddelande)}</div>` : ''}

      <div class="flex items-center gap-3.5 mb-7">
        <span class="text-ads-muted text-sm">Konto</span>
        <div class="relative">
          <button
            id="account-switcher-btn"
            onclick="toggleAccountMenu(event)"
            class="inline-flex items-center gap-1.5 bg-white border border-ads-border rounded px-3 py-1.5
                   text-sm font-medium text-ads-text hover:border-ads-blue transition-colors"
          >
            <span id="account-name">Laddar…</span>
            <svg class="w-3.5 h-3.5 text-ads-muted" fill="none" viewBox="0 0 20 20">
              <path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M5 8l5 5 5-5"/>
            </svg>
          </button>
          <ul id="account-menu"
              class="hidden absolute left-0 top-full mt-1 bg-white border border-ads-border
                     rounded shadow-lg z-50 min-w-[200px] py-1"
              role="menu">
          </ul>
        </div>
      </div>

      <div class="flex items-center justify-between flex-wrap gap-3 mb-6">
        <h2 class="text-lg font-semibold text-ads-text">Välj projekt</h2>
        <div class="relative">
          <label for="project-search" class="sr-only">Sök projekt</label>
          <svg class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-ads-muted"
               fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <circle cx="11" cy="11" r="6"/><path stroke-linecap="round" d="M20 20l-3-3"/>
          </svg>
          <input
            id="project-search"
            type="search"
            placeholder="sök projekt…"
            oninput="filterProjects()"
            class="pl-8 pr-3 py-1.5 border border-ads-border rounded text-sm w-52
                   focus:outline-none focus:ring-1 focus:ring-ads-blue focus:border-ads-blue"
          />
        </div>
      </div>

      <div id="project-grid"></div>
    </div>`;

  await loadPickerData();
}

async function loadPickerData(hubIdx) {
  if (hubIdx !== undefined) _hubIdx = hubIdx;

  const gridEl = document.getElementById('project-grid');
  if (!gridEl) return;

  renderSkeletons(gridEl);

  try {
    if (_hubs.length === 0) {
      _hubs = await listHubs();
    }

    if (_hubs.length === 0) {
      gridEl.innerHTML = centeredMsg('Inga projekt i det här kontot.');
      return;
    }

    if (_onskatHubId) {
      const idx = _hubs.findIndex(h => h.id === _onskatHubId);
      if (idx >= 0) _hubIdx = idx;
      _onskatHubId = null;
    }
    if (!_hubs[_hubIdx]) _hubIdx = 0;
    const hub = _hubs[_hubIdx];
    // Bara om projektväljaren fortfarande visas (man kan ha gått vidare).
    if (document.getElementById('project-grid') === gridEl) skrivAdress(kontoAdress(), 'ersatt');

    const nameEl = document.getElementById('account-name');
    if (nameEl) nameEl.innerHTML = escapeHtmlApp(hub.attributes.name) + regionMarke(hub);

    if (!_projCache[hub.id]) {
      _projCache[hub.id] = await listProjects(hub.id);
    }

    renderProjectGrid(_projCache[hub.id]);

  } catch (err) {
    const idx = _hubIdx;
    if (gridEl) gridEl.innerHTML = `
      <div class="text-center py-16">
        <p class="text-ads-muted text-sm mb-3">Det gick inte att hämta projekten.</p>
        <button onclick="loadPickerData(${idx})" class="text-ads-blue text-sm hover:underline">Försök igen</button>
      </div>`;
  }
}

function filterProjects() {
  const hub = _hubs[_hubIdx];
  if (!hub || !_projCache[hub.id]) return;
  renderProjectGrid(_projCache[hub.id], document.getElementById('project-search')?.value || '');
}

function renderSkeletons(container) {
  container.innerHTML = `
    <div class="grid gap-4" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr))">
      ${Array.from({ length: 6 }, () => `
        <div class="bg-white border border-ads-border rounded-lg p-5 animate-pulse">
          <div class="h-4 bg-slate-200 rounded w-3/4 mb-2.5"></div>
          <div class="h-3 bg-slate-200 rounded w-2/5 mb-5"></div>
          <div class="flex gap-1.5">
            <div class="h-5 bg-slate-200 rounded-full w-14"></div>
            <div class="h-5 bg-slate-200 rounded-full w-10"></div>
          </div>
        </div>`).join('')}
    </div>`;
}

function escapeHtmlApp(text) {
  return String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function centeredMsg(text) {
  return `<p class="text-center text-ads-muted text-sm py-16">${text}</p>`;
}

function renderProjectGrid(projects, query = '') {
  const gridEl = document.getElementById('project-grid');
  if (!gridEl) return;

  const q = query.trim().toLowerCase();
  const visible = q
    ? projects.filter(p => (p.attributes.name || '').toLowerCase().includes(q))
    : projects;

  if (!visible.length) {
    gridEl.innerHTML = centeredMsg(q ? 'Inga projekt matchar din sökning.' : 'Inga projekt i det här kontot.');
    return;
  }

  const fav    = favoriter();
  const favs   = visible.filter(p => fav.has(p.id));
  const ovriga = visible.filter(p => !fav.has(p.id));
  const grid   = lista => `
    <div class="grid gap-4" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr))">
      ${lista.map(projectCard).join('')}
    </div>`;
  const rubrik = text => `<h2 class="text-xs font-semibold uppercase tracking-wide text-ads-muted mb-2">${text}</h2>`;

  gridEl.innerHTML = favs.length
    ? `${rubrik('Favoriter')}${grid(favs)}${ovriga.length ? `<div class="mt-8">${rubrik('Alla projekt')}${grid(ovriga)}</div>` : ''}`
    : grid(ovriga);
}

// ── Favoritprojekt ─────────────────────────────────────────────────────────────
// Sparas per konto i den här webbläsaren.

function favoritNyckel() {
  return `fc-favoriter:${_hubs[_hubIdx]?.id || ''}`;
}

function favoriter() {
  try { return new Set(JSON.parse(localStorage.getItem(favoritNyckel()) || '[]')); } catch { return new Set(); }
}

function toggleFavorit(event, projectId) {
  event.stopPropagation();
  const fav = favoriter();
  if (fav.has(projectId)) fav.delete(projectId); else fav.add(projectId);
  try { localStorage.setItem(favoritNyckel(), JSON.stringify([...fav])); } catch { /* inte kritiskt */ }
  filterProjects();
}

const STATUS_MAP = {
  active:   { label: 'Aktivt',    dot: 'bg-green-500', pill: 'bg-green-50 text-green-700'   },
  planning: { label: 'Planering', dot: 'bg-amber-400', pill: 'bg-amber-50 text-amber-700'   },
  dormant:  { label: 'Vilande',   dot: 'bg-gray-400',  pill: 'bg-slate-100 text-slate-500'  },
};

function normalizeStatus(raw) {
  const r = (raw || '').toLowerCase();
  if (r === 'active') return 'active';
  if (r === 'planning' || r === 'creating') return 'planning';
  return 'dormant';
}

function inferModules(p) {
  const ext = (p?.attributes?.extension?.type || '').toLowerCase();
  if (ext.includes('acc')) return ['Docs', 'Build', 'Model'];
  if (ext.includes('bim360')) return ['Docs', 'Build'];
  return [];
}

function projectCard(p) {
  const name   = p.attributes.name || '(namnlöst)';
  const status = normalizeStatus(p.attributes.status);
  const { label, dot, pill } = STATUS_MAP[status];
  const tags   = inferModules(p);
  const safeId = p.id.replace(/'/g, "\\'");
  const fav    = favoriter().has(p.id);
  const favTxt = fav ? 'Ta bort från favoriter' : 'Lägg till som favorit';

  return `
    <div class="relative">
    <button
      onclick="toggleFavorit(event, '${safeId}')"
      title="${favTxt}" aria-label="${favTxt}" aria-pressed="${fav}"
      class="absolute top-3 right-3 z-10 p-1 rounded hover:bg-ads-gray ${fav ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'}"
    ><svg class="w-4 h-4" viewBox="0 0 24 24" fill="${fav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8"><path stroke-linejoin="round" d="M11.48 3.5a.56.56 0 0 1 1.04 0l2.13 5.11a.56.56 0 0 0 .47.35l5.52.44c.5.04.7.66.32.99l-4.2 3.6a.56.56 0 0 0-.18.56l1.28 5.39a.56.56 0 0 1-.84.61l-4.72-2.88a.56.56 0 0 0-.59 0l-4.72 2.88a.56.56 0 0 1-.84-.61l1.28-5.39a.56.56 0 0 0-.18-.56l-4.2-3.6a.56.56 0 0 1 .32-.99l5.52-.44a.56.56 0 0 0 .47-.35z"/></svg></button>
    <button
      onclick="selectProject('${safeId}')"
      class="group w-full bg-white border border-ads-border rounded-lg p-5 text-left
             hover:-translate-y-0.5 hover:shadow-md transition-all duration-150
             focus:outline-none focus:ring-2 focus:ring-ads-blue focus:ring-offset-1"
      aria-label="${name}"
    >
      <h3 class="font-semibold text-ads-text text-sm leading-snug mb-2 line-clamp-2 pr-6">${name}</h3>
      <div class="mb-3">
        <span class="inline-flex items-center gap-1.5 ${pill} text-xs px-2 py-0.5 rounded-full font-medium">
          <span class="${dot} w-1.5 h-1.5 rounded-full shrink-0"></span>${label}
        </span>
      </div>
      <div class="flex flex-wrap gap-1 min-h-[22px] mb-4">
        ${tags.map(t => `<span class="bg-ads-gray text-ads-muted text-xs px-2 py-0.5 rounded-full">${t}</span>`).join('')}
      </div>
      <div class="flex justify-end border-t border-ads-border pt-3">
        <span class="inline-flex items-center gap-1 text-ads-blue text-xs font-medium group-hover:underline">Öppna <svg class="w-3 h-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3"/></svg></span>
      </div>
    </button>
    </div>`;
}

// ── Serverregion ───────────────────────────────────────────────────────────────
// Det valda kontots region: 'US' eller 'EMEA'. api.js läser den för varje anrop.

function aktuellRegion(hub = _hubs[_hubIdx]) {
  return hub?.attributes?.region || 'US';
}

// Kort märkning för gränssnittet: EU eller US (andra regioner med sitt namn).
function regionEtikett(hub) {
  const r = aktuellRegion(hub);
  return r === 'EMEA' ? 'EU' : r;
}

function regionMarke(hub) {
  return `<span class="ml-1.5 inline-block rounded border border-ads-border px-1 text-[10px] font-semibold leading-4 text-ads-muted align-middle"
                title="Serverregion">${regionEtikett(hub)}</span>`;
}

// ACC:s webbadress för det valda kontot. EU-konton ligger på acc.autodesk.eu.
function accDoman() {
  return aktuellRegion() === 'EMEA' ? 'acc.autodesk.eu' : 'acc.autodesk.com';
}

function toggleAccountMenu(event) {
  event.stopPropagation();
  const menu = document.getElementById('account-menu');
  if (!menu || _hubs.length <= 1) return;

  const isOpen = !menu.classList.contains('hidden');

  if (isOpen) {
    menu.classList.add('hidden');
    return;
  }

  menu.innerHTML = _hubs.map((h, i) => `
    <li role="menuitem">
      <button
        onclick="switchHub(${i})"
        class="w-full text-left px-4 py-2 text-sm hover:bg-ads-gray transition-colors ${
          i === _hubIdx ? 'font-semibold text-ads-blue' : 'text-ads-text'
        }"
      >${escapeHtmlApp(h.attributes.name)}${regionMarke(h)}</button>
    </li>`).join('');

  menu.classList.remove('hidden');

  setTimeout(() => {
    document.addEventListener('click', function closeMenu() {
      document.getElementById('account-menu')?.classList.add('hidden');
      document.removeEventListener('click', closeMenu);
    });
  }, 0);
}

function switchHub(idx) {
  document.getElementById('account-menu')?.classList.add('hidden');
  const searchEl = document.getElementById('project-search');
  if (searchEl) searchEl.value = '';
  loadPickerData(idx);
}

let _currentProject = null;

function selectProject(projectId) {
  const hub     = _hubs[_hubIdx];
  const project = _projCache[hub?.id]?.find(p => p.id === projectId);
  renderProjectView(project);
}

// historik: 'push' (nytt steg för bakåtknappen), 'ersatt' (byt nuvarande
// adress) eller 'ingen' (adressen stämmer redan, t.ex. efter bakåtknappen).
function renderProjectView(project, flik = 'overview', historik = 'push') {
  _currentProject = project;
  pkReset();
  grReset();
  vkReset();
  vhReset();
  bhReset();
  gkReset();
  soReset();
  visaFlik(flik, historik);
}

// ── Adressen ───────────────────────────────────────────────────────────────────
// Valt konto, projekt och flik står i adressen efter #, till exempel
// #/b.konto/b.projekt/issues. En omladdning öppnar då samma ställe, och
// webbläsarens bakåtknapp går mellan flikar och projekt. Projektväljaren har
// bara kontot: #/b.konto. Inget sparas permanent, så en ny flik börjar i
// projektväljaren.

const FLIKAR = ['overview', 'data-management', 'issues', 'granskningar', 'parameterkontroll',
                'ritningsgranskning', 'veckokontroll', 'vyhantering', 'behorigheter', 'samordning', 'assets'];

let _onskatHubId = null;  // kontot projektväljaren ska visa, från adressen

function lasAdress(hash) {
  const m = /^#\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(hash || '');
  if (!m) return null;
  return {
    hubId:     decodeURIComponent(m[1]),
    projektId: m[2] ? decodeURIComponent(m[2]) : null,
    flik:      FLIKAR.includes(m[3]) ? m[3] : 'overview',
  };
}

function skrivAdress(adress, historik) {
  if (historik === 'ingen') return;
  if ((location.hash || '') === (adress || '')) return;
  history[historik === 'ersatt' ? 'replaceState' : 'pushState'](null, '', adress || location.pathname);
}

function kontoAdress() {
  const hub = _hubs[_hubIdx];
  return hub ? `#/${encodeURIComponent(hub.id)}` : '';
}

function projektAdress(flik) {
  if (!_hubs[_hubIdx] || !_currentProject?.id) return null;
  return `${kontoAdress()}/${encodeURIComponent(_currentProject.id)}/${flik}`;
}

// Öppnar det adressen pekar på: ett projekt och en flik, projektväljaren för
// ett konto, eller projektväljaren som vanligt.
async function oppnaAdress(hash, historik) {
  const a = lasAdress(hash);
  if (!a?.projektId) {
    _onskatHubId = a?.hubId || null;
    return showProjectPicker(null, historik);
  }
  // Samma projekt: byt bara flik, så att det som är inläst finns kvar.
  if (_currentProject?.id === a.projektId && _hubs[_hubIdx]?.id === a.hubId) {
    return visaFlik(a.flik, historik);
  }

  document.getElementById('sidebar').classList.add('hidden');
  document.getElementById('main-content').innerHTML = centeredMsg('Öppnar projektet…');
  try {
    if (!_hubs.length) _hubs = await listHubs();
    const idx = _hubs.findIndex(h => h.id === a.hubId);
    if (idx < 0) {
      return showProjectPicker('Kontot i adressen finns inte bland dina konton. Välj ett projekt.', 'ersatt');
    }
    _hubIdx = idx;
    const hub = _hubs[idx];
    if (!_projCache[hub.id]) _projCache[hub.id] = await listProjects(hub.id);
    const projekt = _projCache[hub.id].find(p => p.id === a.projektId);
    if (!projekt) {
      return showProjectPicker('Projektet i adressen finns inte, eller så har du inte tillgång till det. Välj ett projekt.', 'ersatt');
    }
    renderProjectView(projekt, a.flik, historik);
  } catch (err) {
    showProjectPicker(`Det gick inte att öppna projektet i adressen (${err.message}). Välj ett projekt.`, 'ersatt');
  }
}

window.addEventListener('popstate', () => {
  // Bara när appen visas, inte på inloggningssidan.
  if (document.getElementById('app-header').classList.contains('hidden')) return;
  oppnaAdress(location.hash, 'ingen');
});

// ── Osparat arbete ─────────────────────────────────────────────────────────────
// Webbläsaren frågar "Vill du lämna sidan?" innan omladdning eller stängning om
// något inte är sparat eller håller på att skrivas till ACC.

function osparatArbete() {
  if (typeof _is !== 'undefined') {
    if (_is.kor && !_is.kor.klar) return 'Ärenden sparas just nu.';
    if (_is.andringar?.length)    return `${_is.andringar.length} ändringar i Issues är inte sparade.`;
  }
  const vyer = [
    typeof _vh !== 'undefined' ? _vh : null,
    typeof _vm !== 'undefined' ? _vm : null,
    typeof _vj !== 'undefined' ? _vj : null,
  ];
  if (vyer.some(t => t?.kor && !t.kor.klar)) return 'Vyer uppdateras just nu.';
  if (typeof _so !== 'undefined' && _so?.osparat) return 'Samordningsplanen har osparade ändringar.';
  return null;
}

window.addEventListener('beforeunload', e => {
  if (!osparatArbete()) return;
  e.preventDefault();
  e.returnValue = '';
});

function renderSidebar(activeTab) {
  const sidebar  = document.getElementById('sidebar');
  sidebar.classList.remove('hidden');

  const hubName  = _hubs[_hubIdx]?.attributes?.name || 'BIM Engine';
  const projName = _currentProject?.attributes?.name || 'Projekt';
  const email    = _profile?.email || '';
  const name     = _profile?.name  || email.split('@')[0] || '?';
  const initials = name.split(' ').map(p => p[0]).join('').slice(0, 2).toUpperCase() || '?';

  const ICONS = {
    grid:   `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2" width="7" height="7" rx="1"/><rect x="11" y="2" width="7" height="7" rx="1"/><rect x="2" y="11" width="7" height="7" rx="1"/><rect x="11" y="11" width="7" height="7" rx="1"/></svg>`,
    folder: `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M2 7a2 2 0 0 1 2-2h3.17a2 2 0 0 1 1.42.59l.82.82A2 2 0 0 0 10.83 7H16a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7z"/></svg>`,
    clock:  `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="10" cy="10" r="8"/><path stroke-linecap="round" stroke-linejoin="round" d="M10 6v4l2.5 2.5"/></svg>`,
    cube:   `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M10 2l7 3.5v9L10 18l-7-3.5v-9L10 2z"/><path stroke-linecap="round" stroke-linejoin="round" d="M10 2v16M3 5.5l7 3.5 7-3.5"/></svg>`,
    layers: `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M2 7l8-4 8 4-8 4-8-4z"/><path stroke-linecap="round" stroke-linejoin="round" d="M2 11l8 4 8-4"/><path stroke-linecap="round" stroke-linejoin="round" d="M2 15l8 4 8-4"/></svg>`,
    sheet:  `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="3" width="15" height="14" rx="1.5"/><path stroke-linecap="round" stroke-linejoin="round" d="M2.5 13.5h9v3.5M11.5 13.5h6"/><path stroke-linecap="round" stroke-linejoin="round" d="M13 6.5h3M13 9h3"/></svg>`,
    views:  `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="3" width="15" height="14" rx="1.5"/><path stroke-linecap="round" d="M2.5 8h15M8 8v9"/></svg>`,
    lock:   `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="4" y="9" width="12" height="9" rx="1.5"/><path stroke-linecap="round" d="M7 9V6.5a3 3 0 0 1 6 0V9"/></svg>`,
    week:   `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="4" width="15" height="13.5" rx="1.5"/><path stroke-linecap="round" d="M2.5 8h15M6.5 2.5v3M13.5 2.5v3"/><path stroke-linecap="round" stroke-linejoin="round" d="M7 12.5l1.8 1.8L13 10"/></svg>`,
    plan:   `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path stroke-linecap="round" d="M2.5 7.5h15M7.5 7.5v9M12.5 7.5v9"/><rect x="8.5" y="9" width="3" height="2.5" rx=".5" fill="currentColor" stroke="none"/></svg>`,
    review: `<svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 2.5h5.5l4 4V16a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 16V4A1.5 1.5 0 0 1 6 2.5z"/><path stroke-linecap="round" stroke-linejoin="round" d="M7.5 11.5l1.8 1.8L13 9.5"/></svg>`,
  };

  const navItem = (tab, label, icon) => {
    const active = activeTab === tab;
    return `
      <button onclick="showTab('${tab}')"
              class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded text-sm transition-colors
                     ${active
                       ? 'border border-ads-border bg-white shadow-sm text-ads-text font-medium'
                       : 'border border-transparent text-ads-muted hover:bg-ads-gray'}">
        <span class="${active ? 'text-ads-blue' : ''}">${icon}</span>
        ${label}
      </button>`;
  };

  sidebar.innerHTML = `
    <div class="px-4 pt-3 pb-3 border-b border-dashed border-ads-border shrink-0">
      <p class="text-[10px] font-semibold uppercase tracking-widest text-orange-400 mb-0.5">${hubName} · ${regionEtikett()}</p>
      <div class="flex items-center justify-between gap-2">
        <p class="text-sm font-semibold text-be-charcoal truncate">${projName}</p>
        <button onclick="showProjectPicker()" title="Byt projekt"
                class="shrink-0 text-ads-muted hover:text-ads-text transition-colors">
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" d="M7.5 21 3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5"/>
          </svg>
        </button>
      </div>
    </div>

    <div class="flex-1 overflow-auto px-2 pt-3 pb-2">
      <p class="text-[10px] uppercase tracking-widest text-ads-muted px-2.5 mb-1.5">Verktyg</p>
      ${navItem('overview',        'Översikt',        ICONS.grid)}
      ${navItem('data-management', 'Data Management', ICONS.folder)}
      ${navItem('issues',          'Issues',          ICONS.clock)}
      ${navItem('granskningar',    'Granskningar',    ICONS.review)}
      ${navItem('parameterkontroll', 'Parameterkontroll', ICONS.cube)}
      ${navItem('ritningsgranskning', 'Ritningsgranskning', ICONS.sheet)}
      ${navItem('veckokontroll',   'Veckokontroll',   ICONS.week)}
      ${navItem('vyhantering',     'Vyhantering',     ICONS.views)}
      ${navItem('behorigheter',    'Behörigheter',    ICONS.lock)}
      ${navItem('samordning',      'Samordning',      ICONS.plan)}
      ${navItem('assets',          'Assets',          ICONS.layers)}
    </div>

    <div class="border-t border-ads-border px-3 py-2.5 flex items-center gap-2.5 shrink-0">
      <div class="w-7 h-7 rounded-full bg-be-charcoal text-white flex items-center justify-center
                  text-xs font-bold shrink-0">${initials}</div>
      <div class="min-w-0">
        <p class="text-xs font-medium text-ads-text truncate">${name}</p>
        <p class="text-[10px] text-ads-muted truncate">${email}</p>
      </div>
    </div>`;
}

function showTab(tab) {
  visaFlik(tab, 'push');
}

function visaFlik(tab, historik) {
  if (!FLIKAR.includes(tab)) tab = 'overview';
  const adress = projektAdress(tab);
  if (adress) skrivAdress(adress, historik);
  renderSidebar(tab);
  if (tab === 'overview')        renderOverview();
  if (tab === 'parameterkontroll') pkOppnaFlik();
  if (tab === 'ritningsgranskning') renderRitningsgranskning();
  if (tab === 'veckokontroll')   vkOppnaFlik();
  if (tab === 'vyhantering')     vhOppnaFlik();
  if (tab === 'behorigheter')    bhOppnaFlik();
  if (tab === 'granskningar')    gkOppnaFlik();
  if (tab === 'samordning')      soOppnaFlik();
  if (tab === 'data-management') renderPlaceholder('Data Management');
  if (tab === 'issues')          isOppnaFlik();
  if (tab === 'assets')          renderPlaceholder('Assets');
}

function renderPlaceholder(label) {
  document.getElementById('main-content').innerHTML = `
    <div class="p-8">
      <h2 class="text-lg font-semibold text-ads-text mb-1">${label}</h2>
      <p class="text-ads-muted text-sm">Kommer snart.</p>
    </div>`;
}

function renderOverview() {
  const name = _currentProject?.attributes?.name || 'Projekt';
  document.getElementById('main-content').innerHTML = `
    <div class="p-8">
      <h1 class="text-base font-semibold text-ads-text mb-2">${name}</h1>
      <p class="text-ads-muted text-sm">Projektverktyg kommer snart.</p>
    </div>`;
}

boot();
