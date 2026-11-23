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
  overpass: ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'],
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
// Ókeypis leiðaþjónustan lokar tímabundið ef of margar fyrirspurnir koma í einu: hámark 3 samtímis.
let osrmActive = 0; const osrmQueue = [];
async function osrmSlot(fn) {
  if (osrmActive >= 3) await new Promise((res) => osrmQueue.push(res));
  osrmActive++;
  try { return await fn(); } finally { osrmActive--; osrmQueue.shift()?.(); }
}
function osrmRoute(points) { return osrmSlot(() => osrmRouteNow(points)); }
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

async function geocode(q) {
  const base = `${API.nominatim}?format=json&limit=1&q=${encodeURIComponent(q)}`;
  let j = await getJSON(base + '&countrycodes=is', { headers: { 'Accept-Language': 'is' } }, 'heimilisfangaleitin');
  if (!j.length) j = await getJSON(base, { headers: { 'Accept-Language': 'is' } }, 'heimilisfangaleitin');
  if (!j.length) throw new Error(`Fann ekki „${q}". Prófaðu að bæta við bæjarnafni.`);
  return [parseFloat(j[0].lat), parseFloat(j[0].lon)];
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
    '&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m' +
    '&hourly=temperature_2m,precipitation,snowfall&past_hours=12&forecast_hours=3&wind_speed_unit=ms&timezone=auto';
  const j = await getJSON(url, {}, 'veðurþjónustan');
  const c = j.current, h = j.hourly || {};
  const precip12 = (h.precipitation || []).reduce((s, v) => s + (v || 0), 0) + (h.snowfall || []).reduce((s, v) => s + (v || 0), 0);
  const temps = (h.temperature_2m || []).filter((v) => v != null);
  const crossesZero = temps.some((t) => t <= 0) && temps.some((t) => t > 0);
  const w = {
    temp: c.temperature_2m, wind: c.wind_speed_10m, gust: c.wind_gusts_10m, windFrom: c.wind_direction_10m,
    windName: WIND_NAMES[Math.round(c.wind_direction_10m / 45) % 8], text: weatherText(c.weather_code), code: c.weather_code,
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

/* ---------- Hverfið (OpenStreetMap gögn) ---------- */
const STREET_TYPES = new Set(['residential', 'living_street', 'pedestrian', 'footway', 'path', 'cycleway', 'tertiary', 'secondary', 'primary', 'unclassified', 'steps', 'track', 'bridleway']);
const MAJOR_TYPES = new Set(['primary', 'secondary', 'trunk', 'motorway', 'primary_link', 'secondary_link', 'trunk_link', 'motorway_link']);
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

  covers(box) { return this.boxes.some((b) => b[0] <= box[0] && b[1] <= box[1] && b[2] >= box[2] && b[3] >= box[3]); },

  async load(box) {
    if (this.covers(box)) return false;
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
    let data, lastErr;
    for (const url of API.overpass) {
      try { data = await getJSON(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, 'kortagagnaþjónustan', 30000); break; }
      catch (e) { lastErr = e; }
    }
    if (!data) throw lastErr;
    this.ingest(data.elements || []);
    this.boxes.push(box);
    return true;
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
  coverage(visited, box) {
    let total = 0, done = 0; const byName = new Map(); const unexplored = [];
    for (const s of this.streets.values()) {
      if (box) { const p = s.coords[0]; if (p[0] < box[0] || p[0] > box[2] || p[1] < box[1] || p[1] > box[3]) continue; }
      let hit = 0; for (const k of s.cells) if (visited.has(k)) hit++;
      const f = s.cells.size ? hit / s.cells.size : 0;
      s.explored = f >= 0.5;
      total += s.len; if (s.explored) done += s.len; else unexplored.push(s);
      if (s.name) { const n = byName.get(s.name) || { len: 0, done: 0 }; n.len += s.len; n.done += s.len * f; byName.set(s.name, n); }
    }
    const names = [...byName.entries()].map(([name, v]) => ({ name, f: v.done / v.len }));
    return { total, done, pct: total ? done / total : 0, namedTotal: names.length, namedDone: names.filter((n) => n.f >= 0.5).length, names, unexplored };
  },
};
