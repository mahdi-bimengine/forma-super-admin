const APS_BASE = 'https://developer.api.autodesk.com';

let _token = null;

function setToken(token) {
  _token = token;
}

// Sätts av app.js: hur token förnyas, och vad som händer om det inte går.
let _tokenFornyare = null;
let _tokenUtgangen = null;
let _pagaendeFornyelse = null;

function setTokenFornyare(fornya, utgangen) {
  _tokenFornyare = fornya;
  _tokenUtgangen = utgangen;
}

// Flera anrop kan få 401 samtidigt. De väntar då på samma förnyelse.
async function apsFornyaToken() {
  if (!_tokenFornyare) return false;
  if (!_pagaendeFornyelse) {
    _pagaendeFornyelse = _tokenFornyare().finally(() => { _pagaendeFornyelse = null; });
  }
  return !!(await _pagaendeFornyelse);
}

// ── Serverregion ──────────────────────────────────────────────────────────────
// Varje ACC-konto (hub) ligger i en serverregion, US eller EMEA (EU). Regionen
// står i kontots attributes.region och följer det valda kontot (aktuellRegion i
// app.js). De flesta tjänster hittar rätt region själva utifrån projekt-id.
// Model Coordination, Clash och Model Properties tar emot huvudet x-ads-region
// (utan det gissar Autodesk, vilket fungerar men är långsammare), och Model
// Derivative har en egen adress för EU.

const APS_REGIONSTYRDA = ['/construction/index/', '/bim360/modelset/', '/bim360/clash/'];

function apsRegion() {
  return (typeof aktuellRegion === 'function' && aktuellRegion()) || 'US';
}

function mdBas() {
  return apsRegion() === 'EMEA' ? '/modelderivative/v2/regions/eu/designdata' : '/modelderivative/v2/designdata';
}

// Har Autodesk svarat att kvoten är slut ("API request capacity exceeded") nekas
// allt mot samma tjänst en stund. Då skickas inget mer dit på APS_VILA_MS; anropen
// får samma svar direkt. apsFragaIgen släpper pausen, när användaren ber om det.
const APS_TJANSTER = ['/construction/issues/', '/bim360/modelset/', '/bim360/clash/'];
const APS_VILA_MS  = 3 * 60e3;
const _apsVila = new Map();   // tjänst → { till, text }

function apsFragaIgen() {
  _apsVila.clear();
}

// Alla anrop mot APS med den inloggades token går hit. Får anropet 401 förnyas
// token och anropet görs om en gång. Går det inte visas "Logga in igen".
async function apsFetch(url, opt = {}) {
  if (!_token) throw new Error('No APS token set. Call setToken() first.');
  const tjanst = APS_TJANSTER.find(s => url.includes(s));
  const vila = _apsVila.get(tjanst);
  if (vila?.till > Date.now()) return new Response(vila.text, { status: 403 });
  // Huvudena byggs vid varje försök, så att omförsöket efter en förnyad
  // inloggning skickar den nya token och inte den som just gick ut.
  const gor = () => {
    const huvuden = { ...(opt.headers || {}), Authorization: `Bearer ${_token}` };
    if (APS_REGIONSTYRDA.some(s => url.includes(s))) huvuden['x-ads-region'] = apsRegion();
    return fetch(url, { ...opt, headers: huvuden });
  };
  let res = await gor();
  if (res.status === 401 && await apsFornyaToken()) res = await gor();
  if (res.status === 401) _tokenUtgangen?.();
  if (res.status === 403 && tjanst) {
    const text = await res.clone().text().catch(() => '');
    if (/capacity exceeded/i.test(text)) _apsVila.set(tjanst, { till: Date.now() + APS_VILA_MS, text });
  }
  return res;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function toSafeBase64(str) {
  try {
    return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  } catch {
    return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  }
}

// ── Data Management ───────────────────────────────────────────────────────────

async function listHubs() {
  const res = await apsGet('/project/v1/hubs');
  return res.data;
}

async function listProjects(hubId) {
  const res = await apsGet(`/project/v1/hubs/${hubId}/projects`);
  return res.data;
}

async function getTopFolders(hubId, projectId) {
  const res = await apsGet(`/project/v1/hubs/${hubId}/projects/${projectId}/topFolders`);
  return res.data;
}

async function getFolderContents(projectId, folderId) {
  const res = await apsGet(`/data/v1/projects/${projectId}/folders/${encodeURIComponent(folderId)}/contents`);
  return res.data;
}

// Mappens innehåll tillsammans med senaste versionen av varje fil. ACC lägger
// tip-versionerna i included, så ett anrop per mapp räcker i stället för ett
// anrop per fil. Följer sidbrytningen så att stora mappar kommer med i sin helhet.
async function getFolderContentsWithTips(projectId, folderId) {
  let url = `${APS_BASE}/data/v1/projects/${projectId}/folders/${encodeURIComponent(folderId)}/contents`;
  const poster = [];
  const tips   = {};
  let sidor    = 0;

  while (url && sidor < 20) {
    const res = await apsGetUrl(url);
    poster.push(...(res.data || []));
    (res.included || []).forEach(v => { tips[v.id] = v; });
    url = res.links?.next?.href || null;
    sidor++;
  }
  return { poster, tips, fleraSidor: sidor > 1 };
}

// Senaste versionen av en fil ur tip-listan. Relationen är det säkra spåret,
// men version-urn och item-urn delar nyckel, så den duger som reserv.
function tipVersionOf(item, tips) {
  const viaRelation = item?.relationships?.tip?.data?.id;
  if (viaRelation && tips[viaRelation]) return tips[viaRelation];

  const nyckel = String(item?.id || '').split(':').pop();
  if (!nyckel) return null;
  return Object.values(tips).find(v => String(v.id).includes(nyckel)) || null;
}

// Söker rekursivt genom en mapp och alla undermappar. Svaret är senaste
// versionen av varje träff, så filens item-id plockas ur relationen.
async function searchFolder(projectId, folderId, displayName) {
  const res = await apsGet(
    `/data/v1/projects/${projectId}/folders/${encodeURIComponent(folderId)}/search` +
    `?filter[attributes.displayName]=${encodeURIComponent(displayName)}`
  );
  return (res.data || [])
    .map(v => ({
      itemId: v.relationships?.item?.data?.id,
      namn:   v.attributes?.displayName || v.attributes?.name || '',
      andrad: v.attributes?.lastModifiedTime || null,
    }))
    .filter(t => t.itemId);
}

async function getItemParent(projectId, itemId) {
  const res = await apsGet(`/data/v1/projects/${projectId}/items/${encodeURIComponent(itemId)}/parent`);
  return res.data;
}

async function getItemTip(projectId, itemId) {
  const res = await apsGet(`/data/v1/projects/${projectId}/items/${encodeURIComponent(itemId)}/tip`);
  return res.data;
}

// Signed download links for the file behind an item's tip version.
// Large objects come back as several parts, so this always returns an array.
async function getItemDownload(projectId, itemId) {
  const tip       = await getItemTip(projectId, itemId);
  const storageId = tip?.relationships?.storage?.data?.id;
  if (!storageId) throw new Error('Filen har ingen lagringsplats i ACC.');

  const m = storageId.match(/^urn:adsk\.objects:os\.object:([^/]+)\/(.+)$/);
  if (!m) throw new Error(`Okänt lagrings-id: ${storageId}`);

  const res = await apsGet(
    `/oss/v2/buckets/${m[1]}/objects/${encodeURIComponent(m[2])}/signeds3download`
  );
  return { urls: res.urls || (res.url ? [res.url] : []), size: res.size };
}

// ── Skriva filer till ACC ─────────────────────────────────────────────────────
// Uppladdning i ACC sker i fem steg: skapa en lagringsplats, hämta en signerad
// S3-adress, lägga upp innehållet där, kvittera uppladdningen och till sist
// koppla objektet till en fil (nytt item) eller till en ny version av en fil.

function parseStorageId(storageId) {
  const m = String(storageId).match(/^urn:adsk\.objects:os\.object:([^/]+)\/(.+)$/);
  if (!m) throw new Error(`Okänt lagrings-id: ${storageId}`);
  return { bucket: m[1], key: m[2] };
}

// ACC- och BIM 360-projekt (id inleds med b.) har egna typnamn för filer och
// mappar. Övriga hubbar använder autodesk.core.
function accExtType(projectId, kind) {
  const bim = String(projectId).startsWith('b.');
  return `${kind}:autodesk.${bim ? 'bim360' : 'core'}:${kind === 'folders' ? 'Folder' : 'File'}`;
}

async function createStorage(projectId, folderId, fileName) {
  const res = await apsPostJsonApi(`/data/v1/projects/${projectId}/storage`, {
    jsonapi: { version: '1.0' },
    data: {
      type: 'objects',
      attributes: { name: fileName },
      relationships: { target: { data: { type: 'folders', id: folderId } } },
    },
  });
  return res.data.id;
}

// Filer större än en del laddas upp i delar (S3 multipart): adresserna hämtas
// högst 25 åt gången och samma uploadKey följer med till kvitteringen.
const UPLOAD_DEL = 50 * 1024 * 1024;

async function uploadToStorage(storageId, content, onProgress) {
  const { bucket, key } = parseStorageId(storageId);
  const base = `/oss/v2/buckets/${bucket}/objects/${encodeURIComponent(key)}/signeds3upload`;
  const storlek = content?.size ?? content?.byteLength ?? 0;
  const antal = Math.max(1, Math.ceil(storlek / UPLOAD_DEL));

  if (antal === 1) {
    const signed = await apsGet(base);
    const url    = signed.urls?.[0];
    if (!url) throw new Error('APS lämnade ingen uppladdningsadress.');

    // Går direkt till S3 och ska inte ha någon Authorization-header.
    const put = await fetch(url, { method: 'PUT', body: content });
    if (!put.ok) throw new Error(`Uppladdningen misslyckades (${put.status}).`);
    onProgress?.(1);
    return apsPost(base, { uploadKey: signed.uploadKey });
  }

  const blob = content instanceof Blob ? content : new Blob([content]);
  let uploadKey = null;
  for (let forsta = 1; forsta <= antal; forsta += 25) {
    const n = Math.min(25, antal - forsta + 1);
    const signed = await apsGet(`${base}?parts=${n}&firstPart=${forsta}${uploadKey ? `&uploadKey=${encodeURIComponent(uploadKey)}` : ''}`);
    uploadKey = signed.uploadKey;
    if ((signed.urls || []).length < n) throw new Error('APS lämnade för få uppladdningsadresser.');
    for (let j = 0; j < n; j++) {
      const del = forsta - 1 + j;
      const put = await fetch(signed.urls[j], { method: 'PUT', body: blob.slice(del * UPLOAD_DEL, (del + 1) * UPLOAD_DEL) });
      if (!put.ok) throw new Error(`Uppladdningen av del ${del + 1} av ${antal} misslyckades (${put.status}).`);
      onProgress?.((del + 1) / antal);
    }
  }
  return apsPost(base, { uploadKey });
}

async function createItem(projectId, folderId, fileName, storageId) {
  const res = await apsPostJsonApi(`/data/v1/projects/${projectId}/items`, {
    jsonapi: { version: '1.0' },
    data: {
      type: 'items',
      attributes: {
        displayName: fileName,
        extension:   { type: accExtType(projectId, 'items'), version: '1.0' },
      },
      relationships: {
        tip:    { data: { type: 'versions', id: '1' } },
        parent: { data: { type: 'folders',  id: folderId } },
      },
    },
    included: [{
      type: 'versions',
      id:   '1',
      attributes: {
        name:      fileName,
        extension: { type: accExtType(projectId, 'versions'), version: '1.0' },
      },
      relationships: { storage: { data: { type: 'objects', id: storageId } } },
    }],
  });
  return res.data.id;
}

async function createVersion(projectId, itemId, fileName, storageId) {
  const res = await apsPostJsonApi(`/data/v1/projects/${projectId}/versions`, {
    jsonapi: { version: '1.0' },
    data: {
      type: 'versions',
      attributes: {
        name:      fileName,
        extension: { type: accExtType(projectId, 'versions'), version: '1.0' },
      },
      relationships: {
        item:    { data: { type: 'items',   id: itemId } },
        storage: { data: { type: 'objects', id: storageId } },
      },
    },
  });
  return res.data.id;
}

async function createFolder(projectId, parentFolderId, name) {
  const res = await apsPostJsonApi(`/data/v1/projects/${projectId}/folders`, {
    jsonapi: { version: '1.0' },
    data: {
      type: 'folders',
      attributes: {
        name,
        extension: { type: accExtType(projectId, 'folders'), version: '1.0' },
      },
      relationships: { parent: { data: { type: 'folders', id: parentFolderId } } },
    },
  });
  return res.data.id;
}

// Skriver text till en fil i ACC. Finns filen redan läggs den upp som en ny
// version, annars skapas den. Returnerar filens item-id.
async function writeTextFile(projectId, folderId, fileName, text, existingItemId) {
  const storageId = await createStorage(projectId, folderId, fileName);
  await uploadToStorage(storageId, text);
  return existingItemId
    ? (await createVersion(projectId, existingItemId, fileName, storageId), existingItemId)
    : createItem(projectId, folderId, fileName, storageId);
}

async function readTextFile(projectId, itemId) {
  const { urls } = await getItemDownload(projectId, itemId);
  if (!urls.length) throw new Error('Filen har ingen nedladdningsadress.');
  const res = await fetch(urls[0]);
  if (!res.ok) throw new Error(`Kunde inte hämta filen (${res.status}).`);
  return res.text();
}

// ── Behörigheter ──────────────────────────────────────────────────────────────

// Bara undermapparna, med sidbrytningen följd så att stora mappar kommer med.
async function getSubfolders(projectId, folderId) {
  let url = `${APS_BASE}/data/v1/projects/${projectId}/folders/${encodeURIComponent(folderId)}/contents` +
            `?filter[type]=folders&page[limit]=200`;
  const mappar = [];
  while (url) {
    const res = await apsGetUrl(url);
    mappar.push(...(res.data || []));
    url = res.links?.next?.href || null;
  }
  return mappar;
}

// Användare, roller och företag med behörighet på mappen. Projekt-id utan "b.".
async function getFolderPermissions(accProjectId, folderId) {
  return apsGet(`/bim360/docs/v1/projects/${accProjectId}/folders/${encodeURIComponent(folderId)}/permissions`);
}

// Sätter, ändrar eller tar bort behörigheter på en mapp. poster är en lista med
// { subjectId, subjectType, actions }. Kräver Hantera (CONTROL) på mappen.
// batch-delete svarar utan innehåll, så svaret läses som text.
async function changeFolderPermissions(accProjectId, folderId, op, poster) {
  const res = await apsFetch(
    `${APS_BASE}/bim360/docs/v1/projects/${accProjectId}/folders/${encodeURIComponent(folderId)}/permissions:batch-${op}`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(poster),
    });
  const text = await res.text();
  if (!res.ok) throw new Error(`APS error ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

// ── Medlemmar (onboarding och offboarding) ──
// Kräver account:write och att den inloggade är projektadministratör.

async function addProjectUser(accProjectId, user) {
  return apsSend('POST', `/construction/admin/v1/projects/${accProjectId}/users`, user);
}

// Svarar utan innehåll, så svaret läses inte som JSON.
async function removeProjectUser(accProjectId, userId) {
  const res = await apsFetch(`${APS_BASE}/construction/admin/v1/projects/${accProjectId}/users/${userId}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`APS error ${res.status}: ${await res.text()}`);
}

// Kontots företag. Konto-id är hubbens id utan b.-prefix.
async function listAccountCompanies(accountId) {
  const ut = [];
  for (let offset = 0; ; offset += 200) {
    const res = await apsGet(`/construction/admin/v1/accounts/${accountId}/companies?limit=200&offset=${offset}`);
    ut.push(...(res.results || []));
    if (ut.length >= (res.pagination?.totalResults ?? 0) || !(res.results || []).length) return ut;
  }
}

// Projektets medlemmar med roller, företag och accessLevels. Kräver account:read.
async function listProjectUsers(accProjectId) {
  const users = [];
  for (let offset = 0; ; offset += 200) {
    const res = await apsGet(`/construction/admin/v1/projects/${accProjectId}/users?limit=200&offset=${offset}`);
    users.push(...(res.results || []));
    if (users.length >= (res.pagination?.totalResults ?? 0) || !(res.results || []).length) return users;
  }
}

// ── Model Derivative ──────────────────────────────────────────────────────────

async function getManifest(urn) {
  const encoded = toSafeBase64(urn);
  const res = await apsFetch(`${APS_BASE}${mdBas()}/${encoded}/manifest`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`APS error ${res.status}: ${await res.text()}`);
  return res.json();
}

async function getDerivativeMetadata(urn) {
  const encoded = toSafeBase64(urn);
  const res = await apsGet(`${mdBas()}/${encoded}/metadata`);
  return res.data.metadata;
}

async function getDerivativeProperties(urn, guid) {
  const encoded = toSafeBase64(urn);
  const res = await apsGet(`${mdBas()}/${encoded}/metadata/${guid}/properties`);
  return res.data.collection;
}

// ── Model Properties (index) ──────────────────────────────────────────────────
// ACC bygger en katalog över alla egenskaper i en modellversion. Varje post har
// name, category, type (String, Boolean, Integer, Double, DbKey) och uom (enhet,
// t.ex. autodesk.unit.unit:millimeters-1.0.1). Parameterns GUID finns inte med.
// batch-status startar indexeringen om den inte redan finns; den tar oftast
// under en minut. Fältlistan kommer som en JSON-post per rad.

async function getModelPropertyFields(projectId, versionUrn) {
  const base = `/construction/index/v2/projects/${mcContainer(projectId)}`;
  let idx = null;
  for (let i = 0; i < 36; i++) {
    const res = await apsPost(`${base}/indexes:batch-status`, { versions: [{ versionUrn }] });
    idx = res.indexes?.[0];
    if (!idx || idx.state !== 'PROCESSING') break;
    await new Promise(r => setTimeout(r, 5000));
  }
  if (idx?.state !== 'FINISHED') {
    throw new Error(`Egenskapskatalogen kunde inte byggas (${idx?.state || 'inget svar'}).`);
  }

  const res = await apsFetch(`${APS_BASE}${base}/indexes/${idx.indexId}/fields`);
  if (!res.ok) throw new Error(`APS error ${res.status}: ${await res.text()}`);
  return (await res.text()).split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
}

// ── Model Coordination ────────────────────────────────────────────────────────
// Adressen är /bim360/modelset/v3/containers/... även för ACC-projekt. Den
// tidigare varianten under /construction/model-set/v3/projects/... finns inte,
// och gav "Failed to fetch" i webbläsaren eftersom svaret kom utan CORS-huvuden.
//
// Container-id är projektets id utan b.-prefix. Svaren sidbryts med
// continuationToken och listorna heter modelSets, modelSetVersions,
// modelSetViews och modelSetViewVersions.

const MC_BASE = '/bim360/modelset/v3/containers';

function mcContainer(projectId) {
  return projectId.startsWith('b.') ? projectId.slice(2) : projectId;
}

async function listModelSets(projectId) {
  const set = await mcSidor(`${MC_BASE}/${mcContainer(projectId)}/modelsets`, res => res.modelSets || []);
  // id är kvar som alias, eftersom Modellkontroll läser ms.id.
  return set.map(s => ({ ...s, id: s.modelSetId || s.id }));
}

async function getModelSetVersions(projectId, modelSetId) {
  const versioner = await mcSidor(
    `${MC_BASE}/${mcContainer(projectId)}/modelsets/${modelSetId}/versions`,
    res => res.modelSetVersions || []
  );
  // Nyaste först, och id som alias för äldre anropare.
  return versioner
    .map(v => ({ ...v, id: v.version ?? v.id }))
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
}

// Innehållet i en model set-version: vilken filversion som ingår, vilken som är
// den senaste, och om samordningen ligger i fas (isTipVersion).
async function getModelSetVersion(projectId, modelSetId, version) {
  return apsGet(`${MC_BASE}/${mcContainer(projectId)}/modelsets/${modelSetId}/versions/${version}`);
}

// De sparade vyerna i ett model set, med namn och vilka modeller vyn består av.
async function listModelSetViews(projectId, modelSetId) {
  return mcSidor(
    `${MC_BASE}/${mcContainer(projectId)}/modelsets/${modelSetId}/views`,
    res => res.modelSetViews || []
  );
}

// Vad vyerna faktiskt innehöll i en bestämd model set-version, per vy.
async function listModelSetViewVersions(projectId, modelSetId, version) {
  return mcSidor(
    `${MC_BASE}/${mcContainer(projectId)}/modelsets/${modelSetId}/versions/${version}/views`,
    res => res.modelSetViewVersions || []
  );
}

// Ändrar vilka modeller en vy innehåller. Model Coordination vill ha både den
// gamla och den nya listan, så att en ändring som någon annan hunnit göra under
// tiden inte skrivs över. Svaret är ett jobb som körs klart i bakgrunden, så vi
// frågar efter det tills det inte längre står Running.
async function updateModelSetViewDefinition(projectId, modelSetId, viewId, gammal, ny) {
  const bas = `${MC_BASE}/${mcContainer(projectId)}/modelsets/${modelSetId}/views/${viewId}`;
  let jobb  = await apsSend('PATCH', bas, { oldDefinition: gammal, newDefinition: ny });

  for (let i = 0; jobb.status === 'Running' && i < 40; i++) {
    await new Promise(r => setTimeout(r, 1500));
    jobb = await apsGet(`${bas}/jobs/${jobb.jobId}`);
  }
  if (jobb.status === 'Running')   throw new Error('Model Coordination blev inte klar i tid. Läs om och kontrollera vyn.');
  if (jobb.status !== 'Succeeded') throw new Error(`Model Coordination svarade ${jobb.status || 'okänt'}.`);
  return jobb;
}

// ── Clash ──
// Clashtjänsten har egen adress men samma container-id och sidbrytning.

const CLASH_BASE = '/bim360/clash/v3/containers';

// Clashgrupper i ett model set som är kopplade till ärenden, med issueId och
// vilka clashar gruppen bestod av när den skapades.
// Clashtjänsten räknar på varje grupp i svaret, så sidorna hålls små. Stora
// sidor kan ta längre än gatewayens cirka 30 sekunder och ge 504.
const CLASH_SIDA = 25;

async function listAssignedClashGroups(projectId, modelSetId) {
  return mcSidor(`${CLASH_BASE}/${mcContainer(projectId)}/modelsets/${modelSetId}/clashes/assigned`, res => res.groups || [], CLASH_SIDA);
}

// Clashkörningarna för en model set-version. Tomt om ingen körning är klar.
async function listClashTests(projectId, modelSetId, version) {
  return mcSidor(`${CLASH_BASE}/${mcContainer(projectId)}/modelsets/${modelSetId}/versions/${version}/tests`, res => res.tests || []);
}

// De ärendekopplade clashgrupperna jämförda med en körning: per grupp vilka
// clashar som finns kvar (existing) och vilka som är lösta (resolved).
// Samma jämförelse för utvalda grupper, högst 20 per anrop. Räknar bara på de
// angivna grupperna och klarar därför stora model set där GET-varianten ovan
// inte hinner bli klar. Svaret har per grupp clashData.clashes: de clashar som
// finns i körningen.
async function postAssignedClashState(projectId, testId, gruppIds) {
  const res = await apsSend('POST', `${CLASH_BASE}/${mcContainer(projectId)}/tests/${testId}/clashes/assigned`, gruppIds);
  return Array.isArray(res) ? res : res?.groups || [];
}

// Clashkörningens resultatfiler: { type, extension, url, headers, validUntil }.
// Adresserna är tillfälliga, så de hämtas på nytt varje gång. Vilka två objekt
// som krockar står bara här (se issues-krock.js).
async function listClashTestResources(projectId, testId) {
  return mcSidor(`${CLASH_BASE}/${mcContainer(projectId)}/tests/${testId}/resources`, res => res.resources || []);
}

async function getAssignedClashState(projectId, testId) {
  return mcSidor(`${CLASH_BASE}/${mcContainer(projectId)}/tests/${testId}/clashes/assigned`, res => res.groups || [], CLASH_SIDA);
}

// Model Coordination sidbryter med continuationToken. Samma token två gånger,
// eller för många sidor, betyder att vi slutar hellre än att snurra vidare.
async function mcSidor(path, plocka, sidstorlek = 200) {
  const alla   = [];
  const sedda  = new Set();
  let   token  = null;

  // Fler sidor tillåts när sidorna är små, så att samma mängd hinner med.
  const maxSidor = Math.max(20, Math.ceil(4000 / sidstorlek));
  for (let sida = 0; sida < maxSidor; sida++) {
    const q = new URLSearchParams({ pageLimit: String(sidstorlek), ...(token ? { continuationToken: token } : {}) });
    const res = await apsGet(`${path}?${q}`);
    alla.push(...plocka(res));

    token = res.page?.continuationToken || null;
    if (!token || sedda.has(token)) break;
    sedda.add(token);
  }
  return alla;
}

// Filerna i en model set-version. Det finns ingen egen items-adress, listan
// ligger i versionen. En Revitfil ger en post per 3D-vy, så de slås ihop till
// en per modell. Fälten name och itemUrn behålls för Modellkontroll.
async function listModelSetItems(projectId, modelSetId, version) {
  const detalj   = await getModelSetVersion(projectId, modelSetId, version);
  const perModell = new Map();

  for (const d of detalj.documentVersions || []) {
    const itemUrn = String(d.documentLineage?.lineageUrn || '').split('#')[0];
    if (!itemUrn || perModell.has(itemUrn)) continue;

    perModell.set(itemUrn, {
      itemUrn,
      versionUrn: d.versionUrn,
      name: d.originalSeedFileVersionName
         || String(d.displayName || '').replace(/^\{[^}]*\}_?/, '')
         || d.displayName || '',
      isTipVersion:   d.isTipVersion,
      documentStatus: d.documentStatus,
    });
  }
  return [...perModell.values()];
}

// ── Issues ────────────────────────────────────────────────────────────────────
// Issues-API:t vill ha projekt-id utan b.-prefix, till skillnad från Data
// Management. En issue måste ha en subtyp, så typerna hämtas först.

function issuesProjektId(projectId) {
  return projectId.startsWith('b.') ? projectId.slice(2) : projectId;
}

async function listIssueTypes(projectId) {
  const res = await apsGet(
    `/construction/issues/v1/projects/${issuesProjektId(projectId)}/issue-types?include=subtypes&limit=100`
  );
  return res.results || [];
}

async function createIssue(projectId, payload) {
  return apsPost(`/construction/issues/v1/projects/${issuesProjektId(projectId)}/issues`, payload);
}

// ── Reviews ───────────────────────────────────────────────────────────────────
// Granskningsverktyget i ACC. Finns inte i BIM 360-projekt. Projekt-id går
// bra med eller utan b.-prefix. Listorna sidbryts med limit/offset, högst 50.

const REVIEWS_BASE = '/construction/reviews/v1/projects';

// Alla aktiva (ej arkiverade) granskningar. onProgress(hämtade, totalt) anropas
// efter varje sida, så att fliken kan visa hur långt läsningen kommit.
async function listReviews(projectId, onProgress) {
  return reviewSidor(`${REVIEWS_BASE}/${projectId}/reviews`, {}, onProgress);
}

// Utan filter ger API:t bara aktiva arbetsflöden, men en äldre granskning kan
// använda ett som sedan stängts av. Därför hämtas båda.
async function listReviewWorkflows(projectId) {
  const bas = `${REVIEWS_BASE}/${projectId}/workflows`;
  const [aktiva, inaktiva] = await Promise.all([
    reviewSidor(bas, { 'filter[status]': 'ACTIVE' }),
    reviewSidor(bas, { 'filter[status]': 'INACTIVE' }),
  ]);
  return [...aktiva, ...inaktiva];
}

// Det arbetsflöde en granskning faktiskt följer. Det kan ha andra steg än
// projektets sparade arbetsflöde med samma id, om det ändrats sedan dess.
async function getReviewWorkflow(projectId, reviewId) {
  return apsGet(`${REVIEWS_BASE}/${projectId}/reviews/${reviewId}/workflow`);
}

// Vad som hänt i granskningens steg i den aktuella rundan: en post per
// deltagare och steg, med status CLAIMED, UNCLAIMED, SUBMITTED eller VOID.
async function getReviewProgress(projectId, reviewId) {
  return reviewSidor(`${REVIEWS_BASE}/${projectId}/reviews/${reviewId}/progress`, {});
}

async function reviewSidor(path, params, onProgress) {
  const alla = [];
  for (let sida = 0; sida < 100; sida++) {
    const q   = new URLSearchParams({ ...params, limit: '50', offset: String(alla.length) });
    const res = await apsGet(`${path}?${q}`);
    const rader  = res.results || [];
    alla.push(...rader);
    const totalt = res.pagination?.totalResults ?? alla.length;
    onProgress?.(alla.length, totalt);
    if (!rader.length || alla.length >= totalt) break;
  }
  return alla;
}

// ── Fetch helpers ─────────────────────────────────────────────────────────────

async function apsGet(path) {
  return apsGetUrl(`${APS_BASE}${path}`);
}

// Samma som apsGet men med absolut adress, för att kunna följa next-länkar.
async function apsGetUrl(url) {
  const res = await apsFetch(url);
  if (!res.ok) throw new Error(`APS error ${res.status}: ${await res.text()}`);
  return res.json();
}

// Data Management kräver Content-Type application/vnd.api+json för sina
// POST-anrop, till skillnad från OSS som vill ha vanlig application/json.
async function apsPostJsonApi(path, body) {
  const res = await apsFetch(`${APS_BASE}${path}`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/vnd.api+json' },
    body:    JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`APS error ${res.status}: ${await res.text()}`);
  return res.json();
}

async function apsPost(path, body) {
  return apsSend('POST', path, body);
}

async function apsSend(method, path, body) {
  const res = await apsFetch(`${APS_BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`APS error ${res.status}: ${await res.text()}`);
  return res.json();
}
