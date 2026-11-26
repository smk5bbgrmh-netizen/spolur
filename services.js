/* Ytri þjónustur og líkan af hverfinu.
 *  - OSRM (fótgöngusnið): leiðir og beygjuleiðbeiningar
 *  - Nominatim: heimilisföng
 *  - Overpass: götur, græn svæði, sjór, stórar umferðargötur og áhugaverðir staðir
 *  - Open-Meteo: veður og hæð yfir sjó
 * Allt er ókeypis og án lykla, en ætlað til hóflegrar notkunar.
 */
'use strict';

const API = {
  osrm: 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/',
  nominatim: 'https://nominatim.openstreetmap.org/search',
  overpass: ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'],
  weather: 'https://api.open-meteo.com/v1/forecast',
  elevation: 'https://api.open-meteo.com/v1/elevation',
};

// Gefst upp ef þjónusta svarar ekki innan tímamarka (sjálfgefið 20 sek), í stað þess að bíða endalaust.
async function getJSON(url, opts, what, timeoutMs = 20000) {
  let res;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try { res = await fetch(url, { ...opts, signal: ctrl.signal }); }
  catch (e) {
    if (ctrl.signal.aborted) throw new Error(`${what[0].toUpperCase() + what.slice(1)} svarar ekki núna. Reyndu aftur eftir smá stund.`);
    throw new Error(`Næ ekki sambandi við ${what}. Athugaðu nettenginguna.`);
  } finally { clearTimeout(timer); }
  if (res.status === 429) throw new Error(`${what} er upptekin. Reyndu aftur eftir smá stund.`);
  if (!res.ok) throw new Error(`${what} svaraði ekki (villa ${res.status}).`);
  return res.json();
}

/* ---------- Leiðir ---------- */
// Ókeypis leiðaþjónustan lokar tímabundið (í nokkrar mínútur) ef of margar fyrirspurnir koma ört:
// ein fyrirspurn í einu og a.m.k. 1 sek á milli (reglur þjónustunnar).
// `cancel()`: ef hún skilar true þegar röðin kemur er hætt við fyrirspurnina (búið að finna nógu margar leiðir).
const OSRM_CANCELLED = 'osrm-cancelled';
let osrmChain = Promise.resolve(), osrmLast = 0;
function osrmSlot(fn, cancel) {
  const run = osrmChain.then(async () => {
    if (cancel?.()) throw new Error(OSRM_CANCELLED);
    const wait = osrmLast + 1000 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (cancel?.()) throw new Error(OSRM_CANCELLED);
    try { return await fn(); } finally { osrmLast = Date.now(); }
  });
  osrmChain = run.catch(() => {});
  return run;
}
function osrmRoute(points, cancel) { return osrmSlot(() => osrmRouteNow(points), cancel); }
async function osrmRouteNow(points) {
  const coords = points.map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
  const j = await getJSON(`${API.osrm}${coords}?overview=full&geometries=geojson&steps=true&continue_straight=false`, {}, 'leiðaþjónustan');
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error('Engin gönguleið fannst héðan.');
  const r = j.routes[0];
  const legs = r.legs || [];
  const steps = [];
  legs.forEach((leg, li) => (leg.steps || []).forEach((s) => {
    const t = s.maneuver?.type;
    if (t === 'depart' && li > 0) return;               // millipunktar eru ekki raunverulegar brottfarir
    if (t === 'arrive' && li < legs.length - 1) return;
    steps.push({ type: t, modifier: s.maneuver.modifier, exit: s.maneuver.exit, name: s.name || '', loc: [s.maneuver.location[1], s.maneuver.location[0]] });
  }));
  return { coords: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]), dist: r.distance, steps };
}

/** Öll heimilisföng sem passa við leitina (t.d. sama gata í mörgum bæjum), með bæjarnafni,
 *  raðað þannig að þau næstu `near` komi fyrst. */
async function geocodeMany(q, near) {
  const base = `${API.nominatim}?format=json&addressdetails=1&limit=10&q=${encodeURIComponent(q)}`;
  let j = await getJSON(base + '&countrycodes=is', { headers: { 'Accept-Language': 'is' } }, 'heimilisfangaleitin');
  if (!j.length) j = await getJSON(base, { headers: { 'Accept-Language': 'is' } }, 'heimilisfangaleitin');
  const seen = new Set(), out = [];
  for (const x of j) {
    const a = x.address || {}, p = [parseFloat(x.lat), parseFloat(x.lon)];
    const street = a.road || a.pedestrian || a.footway || a.square || '';
    const title = (street ? `${street}${a.house_number ? ' ' + a.house_number : ''}` : '') || x.name || String(x.display_name || '').split(',')[0];
    const town = a.town || a.city || a.village || a.hamlet || a.suburb || a.municipality || a.county || '';
    const sub = [a.postcode, town].filter(Boolean).join(' ') || String(x.display_name || '').split(',').slice(1, 3).join(',').trim();
    const label = [title, town].filter(Boolean).join(', ');
    const key = label.toLowerCase();
    // Sama heimilisfang getur komið oftar en einu sinni (hús og inngangur); taka bara eitt
    if (seen.has(key) || out.some((o) => GEO.dist(o.p, p) < 40)) continue;
    seen.add(key);
    out.push({ p, title, sub, label, d: near ? GEO.dist(near, p) : 0 });
  }
  if (near) out.sort((x, y) => x.d - y.d);
  return out;
}
async function geocode(q) {
  const list = await geocodeMany(q);
  if (!list.length) throw new Error(`Fann ekki „${q}". Prófaðu að bæta við bæjarnafni.`);
  return list[0].p;
}

/** Leitar að stöðum (t.d. „bakery") innan `r` metra frá `p`. Notað þegar götugögn vantar. */
async function searchNear(q, p, r) {
  const dLat = r / 110540, dLng = r / (111320 * Math.cos(p[0] * Math.PI / 180));
  const vb = [p[1] - dLng, p[0] + dLat, p[1] + dLng, p[0] - dLat].map((v) => v.toFixed(5)).join(',');
  const j = await getJSON(`${API.nominatim}?format=json&limit=25&bounded=1&viewbox=${vb}&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': 'is' } }, 'staðaleitin');
  return j.map((x) => ({ p: [parseFloat(x.lat), parseFloat(x.lon)], name: x.name || String(x.display_name || '').split(',')[0] }));
}

/* ---------- Áhugaverðir staðir og staðreyndir (Wikipedía) ---------- */
const WIKI = { is: 'https://is.wikipedia.org/w/api.php', en: 'https://en.wikipedia.org/w/api.php' };
// Greinar sem eru sjaldnast áhugaverðar á göngu (ráðuneyti, sendiráð, fyrirtæki o.þ.h.)
const WIKI_SKIP = /^(Ministry|Embassy|Cabinet|Consulate|Ráðuneyti)|\((restaurant|company|bar|hotel|shop|business)\)|ráðuneyti\b/i;

/** Wikipedíugreinar með staðsetningu innan reitsins [s, w, n, e]. */
async function wikiGeo(lang, box) {
  const bb = [box[2], box[1], box[0], box[3]].map((v) => v.toFixed(5)).join('|');
  const j = await getJSON(`${WIKI[lang]}?action=query&list=geosearch&gsbbox=${bb}&gslimit=200&gsprop=type&format=json&origin=*`, {}, 'Wikipedía', 15000);
  if (j.error) throw new Error(j.error.info || 'Wikipedía svaraði ekki.');
  // Sleppa greinum um heil sveitarfélög eða hverfi (t.d. „Miðborg Reykjavíkur"): þær eru ekki staðir sem gengið er framhjá
  const AREA_TYPES = /^(city|adm\d?\w*|country|state)$/;
  return (j.query?.geosearch || []).filter((g) => !WIKI_SKIP.test(g.title) && !AREA_TYPES.test(g.type || '') && !/^(Miðborg|Hverfi)\b/.test(g.title))
    .map((g) => ({ lang, id: g.pageid, title: g.title, p: [g.lat, g.lon] }));
}
/** Inngangur (2–3 setningar), mynd, slóð og íslenskur titill (ef til) fyrir greinar, eftir pageid eða titli. */
async function wikiDetails(lang, { ids, titles }) {
  const sel = ids ? `pageids=${ids.join('|')}` : `titles=${titles.map(encodeURIComponent).join('|')}`;
  const j = await getJSON(`${WIKI[lang]}?action=query&prop=extracts|pageimages|langlinks|info|coordinates&inprop=url&exintro=1&explaintext=1&exsentences=3&exlimit=20` +
    `&piprop=thumbnail&pithumbsize=200&lllang=is&lllimit=500&redirects=1&${sel}&format=json&origin=*`, {}, 'Wikipedía', 15000);
  return Object.values(j.query?.pages || {}).filter((pg) => pg.pageid);
}

/* ---------- Veður ---------- */
const WIND_NAMES = ['norðan', 'norðaustan', 'austan', 'suðaustan', 'sunnan', 'suðvestan', 'vestan', 'norðvestan'];
function weatherText(code) {
  if (code === 0) return 'Heiðskírt';
  if (code <= 2) return 'Léttskýjað';
  if (code === 3) return 'Skýjað';
  if (code <= 48) return 'Þoka';
  if (code <= 57) return 'Súld';
  if (code <= 67) return 'Rigning';
  if (code <= 77) return 'Snjókoma';
  if (code <= 82) return 'Skúrir';
  if (code <= 86) return 'Él';
  return 'Þrumuveður';
}
async function getWeather(p) {
  const url = `${API.weather}?latitude=${p[0].toFixed(3)}&longitude=${p[1].toFixed(3)}` +
    '&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,is_day' +
    '&hourly=temperature_2m,precipitation,snowfall&past_hours=12&forecast_hours=3&wind_speed_unit=ms&timezone=auto';
  const j = await getJSON(url, {}, 'veðurþjónustan');
  const c = j.current, h = j.hourly || {};
  const precip12 = (h.precipitation || []).reduce((s, v) => s + (v || 0), 0) + (h.snowfall || []).reduce((s, v) => s + (v || 0), 0);
  const temps = (h.temperature_2m || []).filter((v) => v != null);
  const crossesZero = temps.some((t) => t <= 0) && temps.some((t) => t > 0);
  const w = {
    temp: c.temperature_2m, wind: c.wind_speed_10m, gust: c.wind_gusts_10m, windFrom: c.wind_direction_10m,
    windName: WIND_NAMES[Math.round(c.wind_direction_10m / 45) % 8], text: weatherText(c.weather_code), code: c.weather_code,
    dark: c.is_day === 0,
  };
  w.ice = c.temperature_2m <= 2 && (precip12 > 0.2 || crossesZero || (c.weather_code >= 56 && c.weather_code <= 77));
  w.windy = c.wind_speed_10m >= 10 || c.wind_gusts_10m >= 18;
  w.storm = c.wind_speed_10m >= 18 || c.wind_gusts_10m >= 28;
  return w;
}

/* ---------- Hæð yfir sjó ---------- */
async function totalAscent(coords) {
  const pts = GEO.resample(coords, Math.max(25, GEO.length(coords) / 90)).slice(0, 100);
  const j = await getJSON(`${API.elevation}?latitude=${pts.map((p) => p[0].toFixed(5)).join(',')}&longitude=${pts.map((p) => p[1].toFixed(5)).join(',')}`, {}, 'hæðarþjónustan');
  const e = j.elevation || [];
  let up = 0; for (let i = 1; i < e.length; i++) if (e[i] > e[i - 1]) up += e[i] - e[i - 1];
  return Math.round(up);
}

/* ---------- Geymsla götugagna í símanum (IndexedDB) ---------- */
const boxCovers = (a, b) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
const boxOverlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const KEEP_TAGS = ['highway', 'footway', 'access', 'area', 'name', 'lit', 'surface', 'natural', 'leisure', 'landuse', 'amenity', 'shop', 'tourism', 'historic'];
function compactEl(el) {
  const t = {}; for (const k of KEEP_TAGS) if (el.tags?.[k] != null) t[k] = el.tags[k];
  if (el.type === 'node') return { n: 1, id: el.id, la: el.lat, lo: el.lon, t };
  return { id: el.id, t, g: GEO.encode((el.geometry || []).map((g) => [g.lat, g.lon])) };
}
function expandEl(r) {
  if (r.n) return { type: 'node', id: r.id, lat: r.la, lon: r.lo, tags: r.t };
  return { type: 'way', id: r.id, tags: r.t, geometry: GEO.decode(r.g).map(([lat, lon]) => ({ lat, lon })) };
}
const AREA_CACHE = (() => {
  const META = 'hverfishringur.areas.v1', MAX = 12;
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('hverfishringur', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('areas');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const req = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => { const t = db.transaction('areas', mode); const q = fn(t.objectStore('areas')); t.oncomplete = () => res(q.result); t.onerror = () => rej(t.error); });
  };
  const list = () => { try { return JSON.parse(localStorage.getItem(META)) || []; } catch { return []; } };
  const saveList = (l) => { try { localStorage.setItem(META, JSON.stringify(l)); } catch {} };
  return {
    list,
    async get(key) { try { return await req('readonly', (s) => s.get(key)); } catch { return null; } },
    async put(box, els) {
      try {
        const key = box.map((v) => v.toFixed(3)).join(',');
        await req('readwrite', (s) => s.put(els.map(compactEl), key));
        let l = list().filter((m) => m.key !== key); l.unshift({ key, box, t: Date.now() });
        for (const old of l.slice(MAX)) await req('readwrite', (s) => s.delete(old.key));
        saveList(l.slice(0, MAX));
      } catch { /* geymslan er aukaatriði */ }
    },
  };
})();

/* ---------- Hverfið (OpenStreetMap gögn) ---------- */
const STREET_TYPES = new Set(['residential', 'living_street', 'pedestrian', 'footway', 'path', 'cycleway', 'tertiary', 'secondary', 'primary', 'unclassified', 'steps', 'track', 'bridleway']);
const MAJOR_TYPES = new Set(['primary', 'secondary', 'trunk', 'motorway', 'primary_link', 'secondary_link', 'trunk_link', 'motorway_link']);
const ROUGH_SURFACES = new Set(['gravel', 'dirt', 'ground', 'grass', 'sand', 'mud', 'earth', 'unpaved', 'pebblestone', 'woodchips', 'rock', 'stepping_stones', 'grass_paver']);
const POI_TYPES = {
  cafe: ['☕', 'Kaffihús'], bakery: ['🥐', 'Bakarí'], ice_cream: ['🍦', 'Ísbúð'], drinking_water: ['🚰', 'Vatnspóstur'],
  artwork: ['🎨', 'Listaverk'], viewpoint: ['🔭', 'Útsýnisstaður'], museum: ['🏛️', 'Safn'], attraction: ['⭐', 'Áhugaverður staður'],
  historic: ['🏚️', 'Sögustaður'], swimming_pool: ['🏊', 'Sundlaug'], playground: ['🛝', 'Leikvöllur'],
};

const AREA = {
  boxes: [],                // [s,w,n,e] svæði sem hafa verið sótt
  streets: new Map(),       // id -> {id, name, coords, cells:Set, len}
  parks: [],                // {poly, bbox}
  waterCells: new Set(),    // reitir nálægt sjó/vatni
  majorCells: new Set(),    // reitir við stórar umferðargötur
  pois: new Map(),          // id -> {id, p, icon, label, name}
  litCells: new Set(),      // reitir með upplýstum götum/stígum (lit=yes)
  darkCells: new Set(),     // reitir með óupplýstum götum/stígum (lit=no)
  steps: new Map(),         // reitur -> punktar á tröppum
  rough: new Map(),         // reitur -> punktar á möl/mold/grasi o.þ.h.
  seenWays: new Set(),

  addPts(index, coords, step) {
    for (const p of GEO.resample(coords, step)) { const k = GEO.cellKey(p); if (!index.has(k)) index.set(k, []); index.get(k).push(p); }
  },
  /** Hve margir metrar leiðarinnar liggja (innan `tol` m) eftir tröppum eða ójöfnum stíg. */
  metersOn(index, coords, tol = 6) {
    if (!index.size) return 0;
    let m = 0;
    for (const p of GEO.resample(coords, 10)) {
      const near = index.get(GEO.cellKey(p)); if (!near) continue;
      if (near.some((q) => GEO.dist(p, q) <= tol)) m += 10;
    }
    return m;
  },

  covers(box) { return this.boxes.some((b) => b[0] <= box[0] && b[1] <= box[1] && b[2] >= box[2] && b[3] >= box[3]); },

  async load(box) {
    if (this.covers(box)) return false;
    // 1) Er svæðið geymt í símanum? Þá þarf ekki að bíða eftir netinu.
    const cached = AREA_CACHE.list();
    const hit = cached.find((m) => boxCovers(m.box, box));
    if (hit) {
      const rows = await AREA_CACHE.get(hit.key);
      if (rows) {
        this.ingest(rows.map(expandEl));
        this.boxes.push(hit.box);
        if (Date.now() - hit.t > 30 * 864e5) this.fetchBox(hit.box).then((els) => AREA_CACHE.put(hit.box, els)).catch(() => {}); // uppfæra í bakgrunni
        return true;
      }
    }
    // 2) Sækja af netinu og geyma
    try {
      const els = await this.fetchBox(box);
      this.ingest(els);
      this.boxes.push(box);
      AREA_CACHE.put(box, els);
      return true;
    } catch (e) {
      // 3) Netið brást: nota þau geymdu svæði sem skarast, ef einhver eru
      const near = cached.filter((m) => boxOverlaps(m.box, box));
      let any = false;
      for (const m of near) { const rows = await AREA_CACHE.get(m.key); if (rows) { this.ingest(rows.map(expandEl)); this.boxes.push(m.box); any = true; } }
      if (any) return true;
      throw e;
    }
  },

  /** Sækir götugögn frá öllum þjónum í einu og notar fyrsta svarið. */
  async fetchBox(box) {
    const bb = box.map((v) => v.toFixed(5)).join(',');
    const q = `[out:json][timeout:25];(
      way["highway"](${bb});
      way["leisure"~"^(park|garden|nature_reserve)$"](${bb});
      way["landuse"~"^(forest|recreation_ground|meadow)$"](${bb});
      way["natural"~"^(coastline|water|wood|beach)$"](${bb});
      node["amenity"~"^(cafe|ice_cream|drinking_water)$"](${bb});
      node["shop"="bakery"](${bb});
      node["tourism"~"^(artwork|viewpoint|museum|attraction)$"](${bb});
      node["historic"](${bb});
      node["leisure"~"^(swimming_pool|playground)$"](${bb});
    );out geom tags;`;
    const ctrls = API.overpass.map(() => new AbortController());
    const timer = setTimeout(() => ctrls.forEach((c) => c.abort()), 15000);
    try {
      const data = await Promise.any(API.overpass.map(async (url, i) => {
        const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctrls[i].signal });
        if (!res.ok) throw new Error(String(res.status));
        const j = await res.json();
        if (j.remark && /error|timed out/i.test(j.remark)) throw new Error(j.remark); // þjónn gafst upp á miðri leið
        return j;
      }));
      ctrls.forEach((c) => c.abort()); // hætta við hina
      return data.elements || [];
    } catch {
      throw new Error('Kortagagnaþjónustan svarar ekki núna. Reyndu aftur eftir smá stund.');
    } finally { clearTimeout(timer); }
  },

  ingest(elements) {
    for (const el of elements) {
      const t = el.tags || {};
      if (el.type === 'node') {
        const kind = t.amenity || (t.shop === 'bakery' && 'bakery') || t.tourism || t.leisure || (t.historic && 'historic');
        const def = POI_TYPES[kind];
        if (def && !this.pois.has(el.id)) this.pois.set(el.id, { id: el.id, p: [el.lat, el.lon], icon: def[0], label: def[1], name: t.name || '' });
        continue;
      }
      if (el.type !== 'way' || !el.geometry) continue;
      const c = el.geometry.map((g) => [g.lat, g.lon]);
      const hw = t.highway;
      if (hw) {
        if (this.seenWays.has(el.id)) continue;
        this.seenWays.add(el.id);
        if (t.lit === 'yes' || t.lit === 'automatic' || t.lit === '24/7') for (const k of GEO.cellsOf(c)) this.litCells.add(k);
        else if (t.lit === 'no') for (const k of GEO.cellsOf(c)) this.darkCells.add(k);
        if (hw === 'steps') {
          // Endar trappanna eru oft á venjulegum stíg; nota aðeins miðhlutann (og miðjuna á stuttum tröppum)
          const L = GEO.length(c);
          this.addPts(this.steps, L > 8 ? GEO.resample(c, 3).filter((p) => GEO.dist(p, c[0]) > 3 && GEO.dist(p, c[c.length - 1]) > 3) : [GEO.along(c, 0.5)], 3);
        } else if (ROUGH_SURFACES.has(t.surface) || (hw === 'track' && !t.surface)) this.addPts(this.rough, c, 5);
        if (MAJOR_TYPES.has(hw)) for (const k of GEO.cellsOf(c, 1)) this.majorCells.add(k);
        const sidewalk = hw === 'footway' && (t.footway === 'sidewalk' || t.footway === 'crossing');
        if (STREET_TYPES.has(hw) && !sidewalk && t.access !== 'private' && t.area !== 'yes' && !this.streets.has(el.id)) {
          this.streets.set(el.id, { id: el.id, name: t.name || '', coords: c, cells: GEO.cellsOf(c), len: GEO.length(c) });
        }
        continue;
      }
      if (t.natural === 'coastline' || t.natural === 'water' || t.natural === 'beach') { for (const k of GEO.cellsOf(c, 2, 30)) this.waterCells.add(k); continue; }
      if (c.length > 3) this.parks.push({ poly: c, bbox: GEO.bboxOf(c) });
    }
  },

  inGreen(p) {
    for (const g of this.parks) {
      const [s, w, n, e] = g.bbox;
      if (p[0] >= s && p[0] <= n && p[1] >= w && p[1] <= e && GEO.pointInPolygon(p, g.poly)) return true;
    }
    return false;
  },

  /** Hversu stór hluti hverrar götu hefur verið genginn. */
  /** mark=false: bara telja, án þess að breyta merkingunni sem kortið notar (s.explored). */
  coverage(visited, box, mark = true) {
    let total = 0, done = 0; const byName = new Map(); const unexplored = [];
    for (const s of this.streets.values()) {
      if (box) { const p = s.coords[0]; if (p[0] < box[0] || p[0] > box[2] || p[1] < box[1] || p[1] > box[3]) continue; }
      let hit = 0; for (const k of s.cells) if (visited.has(k)) hit++;
      const f = s.cells.size ? hit / s.cells.size : 0, explored = f >= 0.5;
      if (mark) s.explored = explored;
      total += s.len; if (explored) done += s.len; else unexplored.push(s);
      if (s.name) { const n = byName.get(s.name) || { len: 0, done: 0 }; n.len += s.len; n.done += s.len * f; byName.set(s.name, n); }
    }
    const names = [...byName.entries()].map(([name, v]) => ({ name, f: v.done / v.len }));
    return { total, done, pct: total ? done / total : 0, namedTotal: names.length, namedDone: names.filter((n) => n.f >= 0.5).length, names, unexplored };
  },
};
