/* Spölur (áður Hverfishringur) — viðmót og rökfræði appsins.
 * Treystir á geo.js (GEO) og services.js (osrmRoute, geocode, getWeather, totalAscent, AREA).
 */
'use strict';

const $ = (id) => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const fmt1 = (v) => v.toLocaleString('is-IS', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtKm = (m) => fmt1(m / 1000);
const ll = (p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
const STORE = 'hverfishringur.walks.v1';
const TOL = 0.10; // ±10% frá óskaðri vegalengd telst í lagi

/* =========================================================
 * Ástand og geymsla
 * ========================================================= */
const state = {
  start: null, dest: null, mode: 'loop', route: null, shown: [], walks: loadWalks(),
  track: null, nav: null, weather: null, weatherAt: null, tab: 'plan', period: 'all',
  favs: loadList('hverfishringur.favs.v1'), rejected: loadList('hverfishringur.rejected.v1'),
};
function loadList(key) { try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; } }
function saveList(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { showMsg('Minni tækisins er fullt.', true); } }
const saveFavs = () => saveList('hverfishringur.favs.v1', state.favs);
const saveRejected = () => saveList('hverfishringur.rejected.v1', state.rejected);
function loadWalks() { try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch { return []; } }
function saveWalks() {
  try { localStorage.setItem(STORE, JSON.stringify(state.walks)); }
  catch { showMsg('Minni tækisins er fullt. Afritaðu söguna og eyddu gömlum ferðum.', true); }
}
let visitedCache = null;
function visited() {
  if (!visitedCache) { visitedCache = new Set(); for (const w of state.walks) for (const k of GEO.cellsOf(w.coords)) visitedCache.add(k); }
  return visitedCache;
}
/** Sama og visited(), en bara ferðir sem gefa stig (GPS-skráðar). Notað fyrir áfanga. */
let visitedPtsCache = null;
function visitedPts() {
  if (!visitedPtsCache) { visitedPtsCache = new Set(); for (const w of state.walks) if (countedDist(w) > 0) for (const k of GEO.cellsOf(w.coords)) visitedPtsCache.add(k); }
  return visitedPtsCache;
}
const walksChanged = () => { visitedCache = null; visitedPtsCache = null; updateMyPace(); saveWalks(); drawHistory(); renderLog(); renderDash(); renderFavs(); if (state.tab === 'area') renderArea(); };

/* =========================================================
 * Kort
 * ========================================================= */
const map = L.map('map', { zoomControl: false }).setView([64.1355, -21.8954], 13);
L.control.zoom({ position: 'topright' }).addTo(map);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const layers = {};
for (const k of ['todo', 'history', 'route', 'poi', 'track', 'pins', 'me']) layers[k] = L.layerGroup().addTo(map);
const dot = (color, size = 16) => L.divIcon({ className: '', html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
const emojiIcon = (e) => L.divIcon({ className: 'poi-icon', html: e, iconSize: [24, 24], iconAnchor: [12, 12] });

function drawPins() {
  layers.pins.clearLayers();
  if (state.start) L.marker(state.start, { icon: dot(css('--accent')), title: 'Byrjun' }).addTo(layers.pins);
  if (state.mode === 'dest' && state.dest) L.marker(state.dest, { icon: dot(css('--route')), title: 'Endastöð' }).addTo(layers.pins);
}
function drawHistory() {
  layers.history.clearLayers();
  if (!$('chk-all').checked || !state.walks.length) return;
  L.polyline(state.walks.map((w) => w.coords), { color: css('--walked'), weight: 4, opacity: 0.45, interactive: false }).addTo(layers.history);
}
function drawTodo() {
  layers.todo.clearLayers();
  if (state.tab !== 'area' || !$('chk-todo').checked || !AREA.streets.size) return;
  const todo = [], done = [];
  for (const s of AREA.streets.values()) (s.explored ? done : todo).push(s.coords);
  if (todo.length) L.polyline(todo, { color: css('--todo'), weight: 3, opacity: 0.85, dashArray: '4 5', interactive: false }).addTo(layers.todo);
}

/* =========================================================
 * Smá viðmótshjálp
 * ========================================================= */
function showMsg(text, err = false, id = 'msg') { const m = $(id); m.hidden = !text; m.textContent = text || ''; m.classList.toggle('err', !!err); }
function setBusy(b, label = 'Reikna…') {
  for (const id of ['btn-gen', 'btn-again', 'btn-explore']) $(id).disabled = b;
  $('btn-gen').textContent = b ? label : 'Búa til leið';
}
function resetRoute() {
  state.route = null; state.alts = null; layers.route.clearLayers(); layers.poi.clearLayers(); $('result').hidden = true; $('summary').hidden = true;
}
function forgetShown() { state.shown = []; }

/* =========================================================
 * Upphafsstaður, endastöð og veður
 * ========================================================= */
function setStart(p, label) {
  state.start = p; if (label) $('start-input').value = label;
  forgetShown(); resetRoute(); drawPins(); loadWeather(p);
}
function setDest(p, label) { state.dest = p; if (label) $('dest-input').value = label; forgetShown(); resetRoute(); drawPins(); }

async function loadWeather(p) {
  if (state.weatherAt && GEO.dist(state.weatherAt.p, p) < 3000 && Date.now() - state.weatherAt.t < 15 * 60e3) return;
  try {
    const w = await getWeather(p);
    state.weather = w; state.weatherAt = { p, t: Date.now() };
    renderWeather();
  } catch { /* veður er aukaatriði; appið virkar án þess */ }
}
function renderWeather() {
  const w = state.weather, el = $('weather');
  if (!w) { el.hidden = true; return; }
  const parts = [`<b>${Math.round(w.temp)}°</b>`, `<span>${w.text}</span>`, `<span>${Math.round(w.wind)} m/s ${w.windName}${w.gust >= w.wind + 4 ? `, hviður ${Math.round(w.gust)}` : ''}</span>`];
  const notes = [];
  if (w.storm) notes.push('⚠ Stormur. Íhugaðu að fresta göngunni.');
  else if (w.windy) notes.push('💨 Hvasst. Appið velur leið frá sjónum og lætur þig byrja á móti vindi svo þú fáir hann í bakið heim.');
  if (w.ice) notes.push('🧊 Hálkuhætta: hiti nálægt frostmarki og úrkoma nýlega. Farðu varlega.');
  el.innerHTML = parts.join('') + notes.map((n) => `<div style="flex-basis:100%;font-size:13px">${n}</div>`).join('');
  el.classList.toggle('alert', !!notes.length);
  el.hidden = false;
}

/* =========================================================
 * Gögn um hverfið (götur, græn svæði, sjór, staðir)
 * ========================================================= */
function boxAround(p, r) {
  const dLat = r / 110540, dLng = r / (111320 * Math.cos(p[0] * Math.PI / 180));
  // Námundað út á fast net svo fleiri leiðir nýti sömu gögn
  const gLat = 0.01, gLng = 0.02;
  return [Math.floor((p[0] - dLat) / gLat) * gLat, Math.floor((p[1] - dLng) / gLng) * gLng, Math.ceil((p[0] + dLat) / gLat) * gLat, Math.ceil((p[1] + dLng) / gLng) * gLng];
}
async function ensureArea(p, r) { return AREA.load(boxAround(p, Math.min(r, 6000))); }

/* =========================================================
 * Leiðasmíði
 * ========================================================= */
/** Velur stefnu fyrir hringinn, með áherslu á svæði með ókönnuðum götum. */
function pickDirection(start, reach, cov) {
  if (!$('chk-explore').checked || !cov) return rand(0, 360);
  const w = new Array(12).fill(0);
  for (const s of cov.unexplored) {
    const p = s.coords[s.coords.length >> 1], d = GEO.dist(start, p);
    if (d < 80 || d > reach) continue;
    w[Math.floor(GEO.bearing(start, p) / 30) % 12] += s.len;
  }
  const total = w.reduce((a, b) => a + b, 0);
  if (!total) return rand(0, 360);
  const sq = w.map((v) => (v / total) ** 2 + 0.01), sum = sq.reduce((a, b) => a + b, 0);
  let x = Math.random() * sum, i = 0;
  while (x > sq[i] && i < 11) { x -= sq[i]; i++; }
  return i * 30 + rand(0, 30);
}

/* ---------- Botnlangar: gata eða stígur genginn fram og til baka ---------- */
/** Finnur staði þar sem leiðin fer inn eftir götu/stíg og sömu leið til baka.
 *  Skilar {tip: snúningspunktur, junction: punktur rétt áður en leiðin beygir inn, len: metrar gengnir tvisvar}. */
function findSpurs(coords, keep = []) {
  const P = GEO.resample(coords, 10), out = [];
  for (let t = 2; t < P.length - 2; t++) {
    let k = 1;
    while (t - k >= 0 && t + k < P.length && GEO.dist(P[t - k], P[t + k]) < 20) k++;
    if (k >= 4) { // a.m.k. ~30 m inn og sömu leið til baka
      // Að ganga inn að stoppi (t.d. bakaríi) og sömu leið út aftur er eðlilegt og telst ekki með
      if (!keep.some((q) => GEO.dist(q, P[t]) < 80)) out.push({ tip: P[t], junction: P[Math.max(0, t - k - 1)], len: 2 * (k - 1) * 10 });
      t += k;
    }
  }
  return out;
}
const spurLen = (coords, keep) => findSpurs(coords, keep).reduce((a, s) => a + s.len, 0);

/** Leið um punkta; ef hún fer fram og til baka við millipunkt er punkturinn færður
 *  að gatnamótunum þar sem botnlanginn byrjar og leiðin reiknuð aftur. Punktar í `keep` (stopp) eru aldrei færðir. */
async function routeVia(points, keep = [], cancel) {
  let pts = points, r = await osrmRoute(pts, cancel);
  for (let pass = 0; pass < 1; pass++) {
    const spurs = findSpurs(r.coords, keep).filter((s) => s.len < r.dist * 0.35);
    if (!spurs.length) break;
    pts = pts.slice(); let moved = false;
    for (const s of spurs) {
      let bi = -1, bd = Infinity;
      for (let i = 1; i < pts.length - 1; i++) { if (keep.includes(pts[i])) continue; const d = GEO.dist(pts[i], s.tip); if (d < bd) { bd = d; bi = i; } }
      if (bi > 0 && bd < 600) { pts[bi] = s.junction; moved = true; }
    }
    if (!moved) break;
    try {
      const r2 = await osrmRoute(pts, cancel);
      if (spurLen(r2.coords, keep) >= spurLen(r.coords, keep)) break;
      r = r2;
    } catch { break; }
  }
  r.spur = spurLen(r.coords, keep) / Math.max(1, r.dist); // hlutfall leiðar sem er gengið tvisvar
  return r;
}

/** Markmið um vegalengd: ±10% ef vegalengd er gefin; ef aðeins tími er gefinn
 *  má leiðin vera allt að 10% styttri en aldrei lengri (svo hún passi í tímann). */
function targetSpec() {
  const target = targetMeters();
  const under = goalSource() === 'in-min';
  return under ? { target, aim: target * 0.95, lo: target * (1 - TOL), hi: target, under }
    : { target, aim: target, lo: target * (1 - TOL), hi: target * (1 + TOL), under };
}
function scoreDist(r, spec) {
  r.err = Math.abs(r.dist - spec.aim) / spec.target;
  r.inBand = r.dist >= spec.lo && r.dist <= spec.hi;
  return r;
}
const better = (a, b) => !b || (a.inBand && !b.inBand) || (a.inBand === b.inBand && a.err + a.spur * 2 < b.err + b.spur * 2);

/** Sameiginleg staða leitarinnar. Leiðaþjónustan leyfir bara eina fyrirspurn á sekúndu, svo leitin
 *  hættir um leið og `want` góðar og ólíkar leiðir eru fundnar, í stað þess að klára allar tilraunir. */
function searchCtx(want) {
  const ctx = { stop: false, good: [], sets: [], onProgress: null };
  ctx.cancel = () => ctx.stop;
  ctx.found = (r) => {
    if (!r.inBand || r.spur >= 0.03 || ctx.good.includes(r)) return;
    const mine = GEO.cellsOf(r.coords);
    if (ctx.sets.some((s) => { let hit = 0; for (const k of mine) if (s.has(k)) hit++; return hit / Math.min(mine.size, s.size) > 0.6; })) return;
    ctx.good.push(r); ctx.sets.push(mine);
    if (ctx.good.length >= want) ctx.stop = true;
    ctx.onProgress?.(ctx.good.length);
  };
  return ctx;
}
/** Ein tilraun í leit: skilar null ef hætt var við hana af því að nógu margar leiðir voru fundnar. */
async function tryRoute(points, keep, ctx) {
  try { return await routeVia(points, keep, ctx?.cancel); }
  catch (e) { if (e.message === OSRM_CANCELLED) return null; throw e; }
}

// Hve mikið lengra gatnakerfið gerir hringinn en beinn hringur. Appið lærir þetta fyrir hverfið
// svo það hitti fyrr á rétta vegalengd (færri fyrirspurnir til leiðaþjónustunnar).
// Hringir og leiðir á endastöð lærast sitt í hvoru lagi (bogaleiðir lengjast meira).
const DETOUR_KEY = { loop: 'hverfishringur.detour', dest: 'hverfishringur.detour.dest' };
const DETOUR = {};
for (const [m, k] of Object.entries(DETOUR_KEY)) { try { DETOUR[m] = parseFloat(localStorage.getItem(k)) || (m === 'loop' ? 1.25 : 1.4); } catch { DETOUR[m] = m === 'loop' ? 1.25 : 1.4; } }
function learnDetour(mode, ratio) {
  DETOUR[mode] = Math.max(1, Math.min(2.5, DETOUR[mode] * 0.7 + ratio * 0.3));
  try { localStorage.setItem(DETOUR_KEY[mode], DETOUR[mode].toFixed(3)); } catch {}
}

async function loopCandidate(start, spec, cov, ctx) {
  const target = spec.aim;
  let radius = target / (2 * Math.PI * DETOUR.loop);
  let dir = pickDirection(start, radius * 2.4, cov);
  const n = target > 6000 ? 4 : 3;
  const jitter = Array.from({ length: n }, () => [rand(-18, 18), rand(0.85, 1.15)]);
  let best = null;
  for (let it = 0; it < 4; it++) {
    if (ctx?.stop && best) break;
    const center = GEO.dest(start, dir, radius), back = (dir + 180) % 360;
    const wps = jitter.map(([da, dr], i) => GEO.dest(center, back + (360 / (n + 1)) * (i + 1) + da, radius * dr));
    const raw = await tryRoute([start, ...wps, start], [], ctx);
    if (!raw) break;
    const r = scoreDist(raw, spec);
    ctx?.found(r);
    if (r.spur < 0.1) learnDetour('loop', r.dist / (2 * Math.PI * radius));
    if (better(r, best)) best = r;
    if (r.inBand && r.spur < 0.03) break;
    if (r.spur >= 0.3) { dir = (dir + 120) % 360; continue; } // hringurinn féll saman (t.d. út á sjó): snúa annað
    radius *= Math.max(0.5, Math.min(1.8, target / r.dist));
  }
  return best;
}

/** Punktar á boga frá `S` til `E` sem er u.þ.b. `L` metrar á lengd og bungar út til hliðar `side` (+1 hægri, -1 vinstri).
 *  Ef bogalengdin er miklu meiri en beina línan verður boginn nær heill hringur, svo leiðin fer hring en ekki fram og til baka. */
function arcPoints(S, E, L, side, jit) {
  // `jit`: fast hliðrun hvers punkts [gráður, hlutfall af radíus], sú sama í öllum ítrunum svo lengdin stillist jafnt og þétt
  const n = jit.length, D = GEO.dist(S, E), base = GEO.bearing(S, E);
  if (D < 50) { // byrjun og endir á sama stað: venjulegur hringur
    const R = L / (2 * Math.PI), dir = jit.dir ?? (jit.dir = rand(0, 360)), C = GEO.dest(S, dir, R), a0 = (dir + 180) % 360;
    return jit.map(([da, dr], i) => GEO.dest(C, a0 + side * 360 * (i + 1) / (n + 1) + da, R * dr));
  }
  // Leysa φ (miðjuhorn bogans) út frá L/D = φ / (2·sin(φ/2))
  const ratio = Math.max(1.001, L / D);
  let lo = 1e-6, hi = 2 * Math.PI - 1e-3;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (m / (2 * Math.sin(m / 2)) < ratio) lo = m; else hi = m; }
  const phi = (lo + hi) / 2, R = D / (2 * Math.sin(phi / 2));
  const M = GEO.dest(S, base, D / 2);
  const C = GEO.dest(M, base - side * 90, R * Math.cos(phi / 2)); // miðja hringsins (hinum megin við bunguna ef φ<π)
  const aS = GEO.bearing(C, S), aE = GEO.bearing(C, E);
  // Snúningsátt sem fer bogann (lengd φ) frá S að E
  const d = Math.abs(((aS + phi * 180 / Math.PI - aE) % 360 + 540) % 360 - 180) < Math.abs(((aS - phi * 180 / Math.PI - aE) % 360 + 540) % 360 - 180) ? 1 : -1;
  return jit.map(([da, dr], i) => GEO.dest(C, aS + d * (phi * 180 / Math.PI) * (i + 1) / (n + 1) + da, R * dr));
}

const directCache = new Map();
async function destCandidate(start, dest, spec, cov, ctx) {
  const target = spec.aim;
  const key = ll(start) + ll(dest);
  if (!directCache.has(key)) directCache.set(key, routeVia([start, dest]).catch((e) => { directCache.delete(key); throw e; }));
  const direct = { ...(await directCache.get(key)) };
  if (!spec.target || direct.dist >= spec.lo) {
    if (spec.target) scoreDist(direct, spec); else Object.assign(direct, { err: 0, inBand: true });
    direct.tooShort = !!spec.target && direct.dist > spec.hi;
    return direct;
  }
  const mid = [(start[0] + dest[0]) / 2, (start[1] + dest[1]) / 2], base = GEO.bearing(start, dest);
  // Velja hlið þar sem fleiri götur eru ókannaðar
  let side = Math.random() < 0.5 ? 1 : -1;
  if ($('chk-explore').checked && cov) {
    let l = 1, r = 1;
    for (const s of cov.unexplored) {
      const p = s.coords[0]; if (GEO.dist(mid, p) > target / 2) continue;
      const rel = (GEO.bearing(mid, p) - base + 360) % 360; if (rel < 180) r += s.len; else l += s.len;
    }
    side = Math.random() < r / (l + r) ? 1 : -1;
  }
  // Fjöldi millipunkta eftir lengd: fleiri punktar halda leiðinni á boganum svo hún fari ekki sömu leið til baka
  let L = Math.max(GEO.dist(start, dest) * 1.05, target / DETOUR.dest);
  const n = Math.max(2, Math.min(5, Math.round(L / 2000)));
  let jit = Array.from({ length: n }, () => [rand(-10, 10), rand(0.92, 1.08)]);
  let best = null, prev = null;
  for (let it = 0; it < 4; it++) {
    if (ctx?.stop && best) break;
    const wps = arcPoints(start, dest, L, side, jit);
    const raw = await tryRoute([start, ...wps, dest], [], ctx);
    if (!raw) break;
    const r = scoreDist(raw, spec);
    ctx?.found(r);
    if (r.spur < 0.1) learnDetour('dest', r.dist / L);
    if (better(r, best)) best = r;
    if (r.inBand && r.spur < 0.03) break;
    // Fer leiðin að mestu fram og til baka (t.d. punktar úti á sjó)? Þá er þessi hlið vonlaus: prófa hina.
    if (r.spur >= 0.3) { side = -side; prev = null; continue; }
    // Næsta ágiskun: lína gegnum síðustu tvær tilraunir (ef hún hallar rétt), annars hlutfall
    let next = L * Math.max(0.5, Math.min(1.8, target / r.dist));
    if (prev) {
      const slope = (r.dist - prev.dist) / (L - prev.L);
      if (slope > 0.3) next = L + (target - r.dist) / slope;
      else { // lengdin haggast ekki (stórar götur eða ár ráða leiðinni): prófa aðra lögun
        jit = Array.from({ length: n }, () => [rand(-25, 25), rand(0.8, 1.2)]);
        prev = null; continue;
      }
    }
    prev = { L, dist: r.dist };
    L = Math.max(GEO.dist(start, dest) * 1.05, Math.min(L * 1.8, Math.max(L * 0.5, next)));
  }
  return best;
}

/* ---------- Stopp á leiðinni (bakarí, kaffihús, heimilisfang o.fl.) ---------- */
const STOP_KINDS = {
  bakery: { icon: '🥐', label: 'Bakarí', search: 'bakery', name: 'bakarí' },
  cafe: { icon: '☕', label: 'Kaffihús', search: 'cafe', name: 'kaffihús' },
  ice_cream: { icon: '🍦', label: 'Ísbúð', search: 'ice cream', name: 'ísbúð' },
  // Íslenskar sundlaugar eru skráðar sem íþróttamiðstöðvar í kortagögnunum (t.d. Grafarvogslaug)
  swimming_pool: { icon: '🏊', label: 'Sundlaug', search: 'sports centre', filter: /laug/i, searchOnly: true, name: 'sundlaug' },
};
const stopCache = new Map();

/** Finnur stoppið: heimilisfang sem notandinn skrifaði, eða stað af valinni tegund
 *  sem passar við vegalengdina (ekki of nálægt, ekki of langt). Skilar null ef ekkert stopp er valið. */
async function resolveStop(spec) {
  const kind = $('in-stop').value; if (!kind) return null;
  const start = state.start, end = state.mode === 'dest' ? state.dest : state.start;
  if (kind === 'addr') {
    const q = $('stop-input').value.trim();
    if (!q) throw new Error('Skrifaðu heimilisfangið sem þú vilt stoppa á.');
    if (!stopCache.has(q)) stopCache.set(q, await geocode(q)); // venjulega þegar valið í valglugganum (pickStop)
    return { p: stopCache.get(q), icon: '📍', name: q };
  }
  const k = STOP_KINDS[kind];
  const L = spec.target ? spec.aim / DETOUR[state.mode] : 0;
  const reach = L ? Math.max(800, L * 0.6) : GEO.dist(start, end) + 1500;
  // Fyrst úr götugögnunum (ef þau eru til), annars leit hjá Nominatim
  let cands = k.searchOnly ? [] : [...AREA.pois.values()].filter((p) => p.label === k.label).map((p) => ({ p: p.p, name: p.name }));
  if (!cands.length) {
    const key = kind + ll(start) + Math.round(reach);
    if (!stopCache.has(key)) stopCache.set(key, await searchNear(k.search, start, reach).catch(() => []));
    cands = stopCache.get(key).filter((c) => !k.filter || k.filter.test(c.name));
  }
  // Krókurinn: hve mikið lengra er að fara um stoppið en beint
  const detour = (c) => GEO.dist(start, c.p) + GEO.dist(c.p, end);
  cands = cands.filter((c) => GEO.dist(start, c.p) > 60);
  if (!cands.length) throw new Error(`Fann ekkert ${k.name} í nágrenninu. Prófaðu aðra tegund eða skrifaðu heimilisfang.`);
  let pool;
  if (L) {
    const ideal = L * 0.4, max = L * 0.6;
    pool = cands.filter((c) => detour(c) <= max).sort((a, b) => Math.abs(detour(a) - ideal) - Math.abs(detour(b) - ideal));
    if (!pool.length) pool = cands.sort((a, b) => detour(a) - detour(b)).slice(0, 1).map((c) => ({ ...c, far: true }));
  } else pool = cands.sort((a, b) => detour(a) - detour(b));
  const pick = pool[Math.floor(Math.random() * Math.min(3, pool.length))]; // smá fjölbreytni í „Annar hringur"
  return { p: pick.p, icon: k.icon, name: pick.name || k.label, label: k.label, far: !!pick.far };
}

/** Leið frá `start` um `stop` að `end` (end = start í hring). Hringur fer út á öðrum boga og heim á hinum. */
async function stopCandidate(start, stop, end, spec, ctx) {
  const loop = end === start, mode = loop ? 'loop' : 'dest';
  const dA = GEO.dist(start, stop), dB = GEO.dist(stop, end);
  if (!spec.target) {
    const r = await routeVia([start, stop, end], [stop]);
    return Object.assign(r, { err: 0, inBand: true });
  }
  const target = spec.aim;
  let L = Math.max((dA + dB) * 1.05, target / DETOUR[mode]);
  let side = Math.random() < 0.5 ? 1 : -1;
  const jitA = Array.from({ length: 4 }, () => [rand(-10, 10), rand(0.92, 1.08)]);
  const jitB = Array.from({ length: 4 }, () => [rand(-10, 10), rand(0.92, 1.08)]);
  let best = null;
  for (let it = 0; it < 4; it++) {
    if (ctx?.stop && best) break;
    let LA, LB;
    if (loop) {
      // Hringur gegnum byrjun og stopp: styttri boginn út, lengri boginn heim
      const R = L / (2 * Math.PI);
      if (dA < 2 * R * 0.98) { const th = 2 * Math.asin(dA / (2 * R)); LA = R * th; LB = L - LA; } else LA = LB = L / 2;
    } else { LA = L * dA / Math.max(1, dA + dB); LB = L - LA; }
    LA = Math.max(LA, dA * 1.05); LB = Math.max(LB, dB * 1.05);
    const nA = Math.max(1, Math.min(4, Math.round(LA / 1800))), nB = Math.max(1, Math.min(4, Math.round(LB / 1800)));
    const wA = dA > 50 ? arcPoints(start, stop, LA, side, jitA.slice(0, nA)) : [];
    const wB = dB > 50 ? arcPoints(stop, end, LB, side, jitB.slice(0, nB)) : [];
    const raw = await tryRoute([start, ...wA, stop, ...wB, end], [stop], ctx);
    if (!raw) break;
    const r = scoreDist(raw, spec);
    ctx?.found(r);
    if (r.spur < 0.1) learnDetour(mode, r.dist / L);
    if (better(r, best)) best = r;
    if (r.inBand && r.spur < 0.03) break;
    if (r.spur >= 0.3) { side = -side; continue; }
    L = Math.max((dA + dB) * 1.05, L * Math.max(0.5, Math.min(1.8, target / r.dist)));
  }
  return best;
}

/** Mælir eiginleika leiðar: nýjar slóðir, endurtekning, sjór, gróður, umferð, staðir. */
function analyze(r, seen) {
  const pts = GEO.resample(r.coords, 20), last = new Map();
  let fresh = 0, repeat = 0, sea = 0, green = 0, major = 0, lit = 0, dark = 0;
  pts.forEach((p, i) => {
    const k = GEO.cellKey(p);
    if (!seen.has(k)) fresh++;
    if (AREA.litCells.has(k)) lit++; else if (AREA.darkCells.has(k)) dark++;
    if (last.has(k) && i - last.get(k) > 6) repeat++;
    last.set(k, i);
    if (AREA.waterCells.has(k)) sea++;
    if (AREA.majorCells.has(k)) major++;
    if (i % 3 === 0 && AREA.inGreen(p)) green += 3;
  });
  const n = Math.max(1, pts.length);
  Object.assign(r, { novelty: fresh / n, backtrack: repeat / n, sea: sea / n, green: Math.min(1, green / n), major: major / n, pois: poisNear(r.coords),
    lit: lit / n, dark: dark / n, stepsM: AREA.metersOn(AREA.steps, r.coords), roughM: AREA.metersOn(AREA.rough, r.coords, 5) });
  return r;
}
function poisNear(coords) {
  if (!AREA.pois.size) return [];
  const cells = GEO.cellsOf(coords, 1), seen = new Set(), out = [];
  for (const p of AREA.pois.values()) {
    if (!cells.has(GEO.cellKey(p.p))) continue;
    const key = p.label + '|' + (p.name || p.id);
    if (!seen.has(key)) { seen.add(key); out.push(p); }
  }
  return out;
}
/** Hve líkt leiðin er höfnuðum leiðum (0–1). */
function rejectedSimilarity(r, rejectedCells) {
  if (!rejectedCells.length) return 0;
  const mine = GEO.cellsOf(r.coords, 0, 30); let best = 0;
  for (const set of rejectedCells) { let hit = 0; for (const k of mine) if (set.has(k)) hit++; best = Math.max(best, hit / Math.max(1, mine.size)); }
  return best;
}
function cost(r, o) {
  let c = r.err * 3 + r.backtrack * 1.5 + (r.spur || 0) * 12; // fram-og-til-baka er mjög óæskilegt
  if (!r.inBand) c += 10;                                       // utan 10% marka: aðeins ef ekkert annað finnst
  c += r.rejectSim > 0.5 ? 5 * r.rejectSim : (r.rejectSim || 0) * 1.5; // forðast leiðir sem var hafnað
  if (o.avoid) c += (1 - r.novelty) * 1.2;
  if (o.pref === 'sea') c -= r.sea * 2;
  if (o.pref === 'green') c -= r.green * 2;
  if (o.pref === 'quiet') c += r.major * 2.5;
  if (o.pref === 'flat') c += (r.ascent || 0) / Math.max(1, r.dist / 1000) / 25;
  if (o.pref === 'poi') c -= Math.min(r.pois.length, 10) * 0.12;
  // Upplýstar leiðir: sterkt ef það er valin ósk, vægar sjálfkrafa þegar dimmt er
  const litW = o.pref === 'lit' ? 1 : o.weather?.dark ? 0.5 : 0;
  if (litW) c += litW * (r.dark * 4 - r.lit * 2);
  // Barnavagn eða hjólastóll: tröppur eru nánast bannaðar, möl og mold óæskileg
  if (o.stroller) c += (r.stepsM > 0 ? 6 + r.stepsM / 20 : 0) + (r.roughM / Math.max(1, r.dist)) * 6;
  if (o.weather?.windy) {
    if (o.pref !== 'sea') c += r.sea * 1.2;
    if (state.mode === 'loop') c += GEO.angleDiff(GEO.bearing(r.coords[0], GEO.along(r.coords, 0.3)), o.weather.windFrom) / 180 * 0.6;
  }
  return c;
}

const num = (id) => parseFloat(String($(id).value).replace(',', '.'));
/** Skrefalengd sem hlutfall af hæð, eftir hraða. Algeng þumalputtaregla í göngu er ~41% af hæð;
 *  skrefin lengjast þegar skokkað er eða hlaupið. Þetta er áætlun, ekki nákvæm mæling. */
function strideM() { return strideFor(num('in-pace') || 5.5); }
/** Skrefalengd fyrir ferð á tilteknum hraða (km/klst), t.d. vistaða ferð. */
function strideFor(kmh) {
  const h = num('in-height');
  if (!(h >= 100 && h <= 230)) return 0;
  return (h / 100) * (kmh < 5 ? 0.40 : kmh < 6.8 ? 0.415 : kmh < 9 ? 0.55 : 0.65);
}
/** Áætluð skref í vistaðri ferð, út frá hæð og meðalhraða ferðarinnar. */
function walkSteps(w) {
  const kmh = w.seconds > 0 ? (w.dist / 1000) / (w.seconds / 3600) : 5.5;
  const s = strideFor(kmh);
  return s ? w.dist / s : 0;
}
const fmtSteps = (n) => (Math.round(n / 100) * 100).toLocaleString('is-IS');
/** Skref gefin en hæð vantar (og ekkert annað markmið sem hægt er að nota). */
/* Markmiðið kemur úr þeim reit sem notandinn skrifaði síðast í (km, mínútur eða skref);
 * hinir tveir fyllast sjálfkrafa út frá hraða og hæð. */
const GOAL_FIELDS = { 'in-km': 'km', 'in-min': 'min', 'in-steps': 'steps' };
function goalSource() {
  // Ef notandinn tæmdi markmiðsreitinn er ekkert markmið (og hinir reitirnir tæmast líka)
  if (state.goalSrc) return num(state.goalSrc) > 0 ? state.goalSrc : null;
  // Ef ekkert hefur verið skrifað enn (t.d. eftir endurhleðslu): fyrsti útfylltur reitur
  return Object.keys(GOAL_FIELDS).find((id) => num(id) > 0) || null;
}
const stepsNeedHeight = () => goalSource() === 'in-steps' && !strideM();

function targetMeters() {
  const src = goalSource(), v = src ? num(src) : 0, pace = num('in-pace'), stride = strideM();
  if (src === 'in-km') return v * 1000;
  if (src === 'in-min') return (v / 60) * pace * 1000;
  if (src === 'in-steps') return stride ? v * stride : 0;
  return 0;
}
/** Fyllir hina reitina út frá markmiðinu (og tæmir þá ef markmiðið var tæmt). */
function syncGoalFields() {
  const src = goalSource(), m = targetMeters(), pace = num('in-pace'), stride = strideM();
  for (const id of Object.keys(GOAL_FIELDS)) {
    const el = $(id);
    el.classList.toggle('auto', !!src && id !== src);
    if (id === src) continue;
    if (!m) { el.value = ''; continue; }
    if (id === 'in-km') el.value = (m / 1000).toFixed(1);
    if (id === 'in-min') el.value = String(Math.round(m / 1000 / pace * 60));
    if (id === 'in-steps') el.value = stride ? String(Math.round(m / stride / 100) * 100) : '';
  }
}
function updateHint() {
  syncGoalFields();
  const src = goalSource(), stride = strideM();
  const from = { 'in-km': 'vegalengdina', 'in-min': 'tímann', 'in-steps': 'skrefin' }[src];
  let t = 'Fylltu inn vegalengd, tíma eða skref – hitt reiknast sjálfkrafa.';
  if (stepsNeedHeight()) t = 'Settu inn hæð þína (cm) svo appið geti áætlað hve langt skrefin ná.';
  else if (src) {
    t = `Leiðin miðast við ${from}; hitt er áætlað út frá völdum hraða${stride ? ' og hæð' : ''}.`;
    if (src === 'in-min') t += ' Leiðin verður ekki lengri en tíminn leyfir.';
    if (!stride) t += ' Settu inn hæð til að sjá áætluð skref.';
  }
  $('target-hint').textContent = t;
}

async function generate() {
  const target = targetMeters();
  if (!state.start) return showMsg('Veldu upphafsstað: smelltu á kortið, notaðu 📍 Hér eða skrifaðu heimilisfang.', true);
  if (stepsNeedHeight()) { $('in-height').focus(); return showMsg('Settu inn hæð þína (cm) svo appið geti reiknað út hve langt skrefin ná.', true); }
  if (state.mode === 'loop' && !target) return showMsg('Segðu hvað þú vilt fara langt, hversu lengi eða hve mörg skref.', true);
  if (state.mode === 'dest' && !state.dest) return showMsg('Skrifaðu inn endastöð eða smelltu á kortið.', true);
  if ($('in-stop').value === 'addr' && !$('stop-input').value.trim()) { $('stop-input').focus(); return showMsg('Skrifaðu heimilisfangið sem þú vilt stoppa á.', true); }

  setBusy(true, 'Sæki götur…'); showMsg('Sæki götur og staði í hverfinu…');
  const notes = [];
  try {
    const span = state.mode === 'loop' ? Math.max(1500, target * 0.45) : Math.max(1500, GEO.dist(state.start, state.dest) * 0.75 + target * 0.25);
    const center = state.mode === 'loop' ? state.start : [(state.start[0] + state.dest[0]) / 2, (state.start[1] + state.dest[1]) / 2];
    // Götugögnin eru sótt samhliða leiðunum: bíða í mesta lagi 4 sek (geymd gögn koma strax),
    // svo halda áfram og nota gögnin þegar leiðirnar eru metnar.
    let areaFailed = false;
    const areaP = ensureArea(center, span).catch(() => { areaFailed = true; });
    await Promise.race([areaP, new Promise((res) => setTimeout(res, 4000))]);

    setBusy(true, 'Reikna leiðir…'); showMsg('Prófa nokkrar leiðir…');
    const pref = $('in-pref').value, avoid = $('chk-new').checked;
    const seen = new Set(visited()); for (const c of state.shown) for (const k of GEO.cellsOf(c)) seen.add(k);
    const cov = AREA.streets.size ? AREA.coverage(visited()) : null;
    const n = pref || $('chk-explore').checked || $('chk-stroller').checked ? 5 : 4;
    const spec = targetSpec();
    if ($('in-stop').value) showMsg('Finn stoppið…');
    const stop = await resolveStop(spec);
    const end = state.mode === 'loop' ? state.start : state.dest;
    const lead = stop ? `Prófa leiðir um ${stop.icon} ${stop.name}…` : 'Prófa nokkrar leiðir…';
    if (stop) showMsg(lead);
    const ctx = searchCtx(3);
    ctx.onProgress = (k) => showMsg(`${lead} ${k === 1 ? '1 góð leið fundin' : `${k} góðar leiðir fundnar`}.`);
    const one = () => (stop ? stopCandidate(state.start, stop.p, end, spec, ctx)
      : state.mode === 'loop' ? loopCandidate(state.start, spec, cov, ctx) : destCandidate(state.start, state.dest, spec, cov, ctx))
      .then((r) => r && Object.assign(r, { stop }));
    const batch = (m = n) => Promise.all(Array.from({ length: m }, () => one().catch((e) => ({ error: e }))));
    let all = (await batch()).filter(Boolean);
    // Ef engin leið er innan 10% eða allar fara fram og til baka: reyna aðra umferð
    if (all.some((r) => !r.error) && !all.some((r) => !r.error && r.inBand && r.spur < 0.03) && !all.some((r) => r.tooShort)) {
      showMsg('Leita að betri leið…'); all = all.concat((await batch(2)).filter(Boolean));
    }
    const results = all.filter((r) => !r.error);
    if (!results.length) throw all[0]?.error || new Error('Engin gönguleið fannst héðan.');
    await areaP; // götugögnin þarf til að meta leiðirnar (sjór, gróður, umferð o.fl.)
    if (areaFailed) notes.push('Náði ekki í götugögn, svo óskir um leið og ókannaðar götur eru ekki teknar með.');
    const rejectedCells = state.rejected.map((enc) => GEO.cellsOf(GEO.decode(enc), 1, 30));
    results.forEach((r) => { analyze(r, seen); r.rejectSim = rejectedSimilarity(r, rejectedCells); });
    if (pref === 'flat') await Promise.all(results.map(async (r) => { try { r.ascent = await totalAscent(r.coords); } catch { r.ascent = 0; } }));
    const stroller = $('chk-stroller').checked;
    const opts = { avoid, pref, weather: state.weather, stroller };
    results.forEach((r) => { r.cost = cost(r, opts); });
    results.sort((a, b) => a.cost - b.cost);

    const alts = pickAlternatives(results);
    const best = alts[0];
    state.alts = alts.length > 1 ? alts : null;
    state.route = best; for (const a of alts) state.shown.push(a.coords);
    $('shared-banner').hidden = true;
    drawRoute(best);
    if (best.tooShort) notes.unshift('Beina leiðin er lengri en markmiðið þitt.');
    else if (!best.inBand) notes.unshift(spec.under ? 'Fann ekki leið sem passar í tímann, þetta er næst því.' : 'Fann ekki leið innan 10% af vegalengdinni, þetta er næst því.');
    if (alts.length > 1) notes.unshift(`${alts.length} leiðir í boði – veldu hér fyrir neðan eða smelltu á línu á kortinu.`);
    if (stop) notes.unshift(`Stopp: ${stop.icon} ${stop.name}.` + (stop.far ? ` Næsta ${STOP_KINDS[$('in-stop').value]?.name || 'stopp'} er nokkuð langt frá, svo leiðin getur orðið lengri.` : ''));
    if (best.spur >= 0.15) notes.push('⚠ Stór hluti leiðarinnar er genginn fram og til baka. Prófaðu „Annar hringur".');
    else if (best.spur >= 0.03) notes.push('Á leiðinni er stuttur kafli sem er genginn fram og til baka.');
    const haveData = AREA.streets.size > 0;
    if (state.weather?.dark && pref !== 'lit' && haveData) notes.push('Það er dimmt úti, svo appið tók upplýstar leiðir fram yfir aðrar.');
    if (stroller && !haveData) notes.push('Gat ekki athugað tröppur og möl af því að götugögn vantar.');
    else if (stroller && best.stepsM > 0) notes.push('⚠ Athugið: fann enga leið alveg án trappa.');
    if (state.weather?.windy && state.mode === 'loop') notes.push(`Leiðin byrjar á móti ${state.weather.windName}áttinni.`);
    showMsg(['Tilbúið.', ...notes].join(' '));
  } catch (e) {
    showMsg(e.message || String(e), true);
  } finally { setBusy(false); }
}

/* =========================================================
 * Birting leiðar, kortaöpp, deiling og GPX
 * ========================================================= */
/** Velur allt að 3 góðar leiðir sem eru ólíkar hver annarri (deila minna en 60% af götunum). */
function pickAlternatives(sorted) {
  const best = sorted[0], out = [best], sets = [GEO.cellsOf(best.coords)];
  for (const r of sorted.slice(1)) {
    if (out.length >= 3) break;
    if (best.inBand && !r.inBand) continue;                  // aðeins leiðir sem standast vegalengdarmörkin
    if (r.spur >= 0.03 || r.cost > best.cost + 1.5) continue; // og eru ekki miklu verri
    const mine = GEO.cellsOf(r.coords);
    const similar = sets.some((s) => { let hit = 0; for (const k of mine) if (s.has(k)) hit++; return hit / Math.min(mine.size, s.size) > 0.6; });
    if (!similar) { out.push(r); sets.push(mine); }
  }
  return out;
}
/** Stutt lýsing á því hvað einkennir leiðina. */
function altTags(r) {
  const t = [];
  if (r.sea > 0.25) t.push('🌊 við sjóinn');
  if (r.green > 0.3) t.push('🌳 grænt');
  if (r.lit > 0.4 && r.dark < 0.1) t.push('💡 upplýst');
  if (r.novelty > 0.6) t.push('✨ nýjar slóðir');
  if (r.major < 0.05 && AREA.streets.size) t.push('🤫 rólegt');
  if (r.pois?.length >= 3) t.push(`📍 ${r.pois.length} staðir`);
  if (r.stepsM > 0 && $('chk-stroller').checked) t.push('⚠ tröppur');
  return t.slice(0, 2).join(' · ');
}
const ALT_COLORS = ['--route', '--walked', '--todo'];
function renderAlts(current) {
  const box = $('alts'); box.textContent = '';
  const alts = state.alts?.includes(current) ? state.alts : null;
  box.hidden = !alts;
  if (!alts) return;
  const pace = parseFloat($('in-pace').value);
  alts.forEach((a, i) => {
    const b = document.createElement('button');
    b.className = 'alt'; b.setAttribute('aria-pressed', a === current);
    b.style.borderLeftColor = css(ALT_COLORS[i]);
    b.innerHTML = `<b>Leið ${i + 1}</b> <span>${fmtKm(a.dist)} km · ${Math.round(a.dist / 1000 / pace * 60)} mín</span><small></small>`;
    b.querySelector('small').textContent = altTags(a);
    b.onclick = () => { state.route = a; drawRoute(a, false); };
    box.appendChild(b);
  });
}

/* ---------- Áhugaverðir staðir á leiðinni (Wikipedía) ---------- */
const SIGHT_NEAR = 70; // metrar frá leiðinni
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
/** Finnur Wikipedíugreinar um staði sem leiðin fer framhjá, í röð eftir leiðinni.
 *  Íslenska Wikipedía fyrst; ensk grein er notuð ef engin íslensk er til um staðinn. */
async function findSights(coords, around = null) {
  // around = [lat, lon]: frjáls ganga, engin leið – leita í kringum staðinn sem notandinn er á
  const [s, w, n, e] = around ? [around[0] - 0.003, around[1] - 0.006, around[0] + 0.003, around[1] + 0.006] : GEO.bboxOf(coords), pad = around ? 0 : 0.001;
  const box = [s - pad, w - pad * 2, n + pad, e + pad * 2];
  const [isG, enG] = await Promise.all(['is', 'en'].map((l) => wikiGeo(l, box).catch(() => [])));
  const pts = around ? null : GEO.resample(coords, 20);
  const place = around ? (g) => ({ ...g, d: GEO.dist(around, g.p), along: null })
    : (g) => { let d = Infinity, idx = 0; pts.forEach((q, i) => { const x = GEO.dist(q, g.p); if (x < d) { d = x; idx = i; } }); return { ...g, d, along: idx * 20 }; };
  const near = (list) => list.map(place).filter((g) => g.d <= (around ? 400 : SIGHT_NEAR));
  const isNear = near(isG), enNear = near(enG);
  const out = [];
  const add = (pg, g, lang) => {
    if (!pg.extract || pg.extract.length < 40) return;
    if (out.some((o) => o.title === pg.title || (GEO.dist(o.p, g.p) < 40 && o.lang !== lang))) return;
    out.push({ title: pg.title, lang, text: pg.extract.replace(/\s+/g, ' ').trim(), img: pg.thumbnail?.source || '', url: pg.fullurl || '', p: g.p, along: g.along, d: Math.round(g.d) });
  };
  for (const ids of chunk(isNear.map((g) => g.id), 20)) for (const pg of await wikiDetails('is', { ids }).catch(() => [])) add(pg, isNear.find((g) => g.id === pg.pageid), 'is');
  // Ensku greinarnar: ef til er íslensk útgáfa er hún sótt í staðinn
  const enPages = [];
  for (const ids of chunk(enNear.map((g) => g.id), 20)) enPages.push(...await wikiDetails('en', { ids }).catch(() => []));
  const toIs = enPages.filter((pg) => pg.langlinks?.[0]?.['*'] && !out.some((o) => o.title === pg.langlinks[0]['*']));
  for (const titles of chunk(toIs.map((pg) => pg.langlinks[0]['*']), 20)) {
    for (const pg of await wikiDetails('is', { titles }).catch(() => [])) {
      const en = toIs.find((x) => x.langlinks[0]['*'] === pg.title); if (en) add(pg, enNear.find((g) => g.id === en.pageid), 'is');
    }
  }
  for (const pg of enPages) add(pg, enNear.find((g) => g.id === pg.pageid), 'en');
  return out.sort((a, b) => (around ? a.d - b.d : a.along - b.along)).slice(0, 15);
}
function sightCard(s, open = false) {
  const el = document.createElement('details'); el.className = 'sight'; el.open = open;
  el.innerHTML = '<summary><span class="sight-img"></span><span class="sight-t"><b></b><small></small></span></summary><p></p><div class="sight-act"><button class="icon-btn" data-a="say">🔊 Hlusta</button><a target="_blank" rel="noopener">Lesa meira á Wikipedíu ↗</a></div>';
  if (s.img) { const im = document.createElement('img'); im.src = s.img; im.alt = ''; im.loading = 'lazy'; el.querySelector('.sight-img').appendChild(im); } else el.querySelector('.sight-img').textContent = '📖';
  el.querySelector('b').textContent = s.title;
  el.querySelector('small').textContent = (s.along != null ? `eftir ${fmtKm(s.along)} km` : '') + (s.lang === 'en' ? ' · á ensku' : '');
  el.querySelector('p').textContent = s.text;
  const a = el.querySelector('a'); if (s.url) a.href = s.url; else a.remove();
  el.querySelector('[data-a=say]').onclick = (ev) => { ev.preventDefault(); sayText(`${s.title}. ${s.text}`, s.lang); };
  return el;
}
function renderSights(r) {
  const box = $('sights'), wrap = $('sights-wrap');
  if (r.sights === undefined) { wrap.hidden = false; box.innerHTML = '<p class="small">Leita að áhugaverðum stöðum á leiðinni…</p>'; return; }
  box.textContent = '';
  wrap.hidden = !r.sights?.length;
  for (const s of r.sights || []) {
    box.appendChild(sightCard(s));
    L.marker(s.p, { icon: emojiIcon('📖'), title: s.title }).bindPopup(`📖 ${s.title}`).addTo(layers.poi);
  }
}
function loadSights(r) {
  if (r.sights !== undefined || r.sightsLoading) return;
  r.sightsLoading = true;
  findSights(r.coords).then((list) => { r.sights = list; }).catch(() => { r.sights = []; })
    .finally(() => { r.sightsLoading = false; if (state.route === r && !state.track) renderSights(r); });
}

/** Les texta upphátt þegar notandinn biður um það (óháð raddleiðsögn). */
function sayText(text, lang = 'is') {
  if (!('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'en' ? 'en-GB' : 'is-IS';
    if (lang !== 'en') { isVoice ??= speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('is')) || null; if (isVoice) u.voice = isVoice; }
    speechSynthesis.speak(u);
  } catch {}
}
/** Mjúkt bjölluhljóð (búið til í vafranum, engin hljóðskrá). */
let audioCtx = null;
function unlockAudio() { try { audioCtx ??= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume?.(); } catch {} }
function bell() {
  try {
    unlockAudio(); const ctx = audioCtx; if (!ctx) return;
    const t0 = ctx.currentTime;
    for (const [f, v, at] of [[1046.5, 0.25, 0], [1568, 0.12, 0], [1318.5, 0.2, 0.18], [1975.5, 0.08, 0.18]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + at); g.gain.exponentialRampToValueAtTime(v, t0 + at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.6);
      o.connect(g).connect(ctx.destination); o.start(t0 + at); o.stop(t0 + at + 1.7);
    }
  } catch {}
  try { navigator.vibrate?.([80, 60, 80]); } catch {}
}
/** Á göngu: þegar komið er að áhugaverðum stað hringir bjalla og staðurinn birtist. */
function checkSights(p) {
  const r = state.track?.free || state.route; if (!r?.sights?.length) return;
  for (const s of r.sights) {
    if (s.passed || GEO.dist(p, s.p) > Math.max(50, (s.trig ?? s.d) + 35)) continue;
    s.passed = true;
    if ($('chk-bell').checked) bell();
    const box = $('sight-now'); box.textContent = '';
    const card = sightCard(s, true);
    const close = document.createElement('button'); close.className = 'icon-btn'; close.textContent = '✕ Loka';
    close.onclick = () => { box.hidden = true; };
    card.querySelector('.sight-act').appendChild(close);
    box.appendChild(card); box.hidden = false;
    break;
  }
}
/** Stutt útgáfa til að vista með ferðinni. */
const sightsForWalk = (list) => (list || []).map(({ title, lang, text, img, url, p, along }) => ({ title, lang, text: text.slice(0, 400), img, url, p, along }));

function drawRoute(r, fit = true) {
  layers.route.clearLayers(); layers.poi.clearLayers();
  const alts = state.alts?.includes(r) ? state.alts : null;
  if (alts) alts.forEach((a, i) => {
    if (a === r) return;
    L.polyline(a.coords, { color: css(ALT_COLORS[i]), weight: 5, opacity: 0.55, dashArray: '8 6' })
      .on('click', () => { state.route = a; drawRoute(a, false); }).addTo(layers.route);
  });
  L.polyline(r.coords, { color: css(ALT_COLORS[alts ? alts.indexOf(r) : 0]), weight: 7, opacity: 0.95 }).addTo(layers.route);
  if (fit) map.fitBounds(L.featureGroup(layers.route.getLayers()).getBounds(), { padding: [30, 30] });
  renderAlts(r);
  const pace = parseFloat($('in-pace').value);
  $('r-km').textContent = fmtKm(r.dist);
  $('r-min').textContent = Math.round(r.dist / 1000 / pace * 60);
  const stride = strideM();
  $('r-steps').textContent = stride ? fmtSteps(r.dist / stride) : '–';
  $('r-new').textContent = r.novelty == null ? '–' : Math.round(r.novelty * 100) + '%';
  $('r-up').textContent = r.ascent == null ? '…' : r.ascent;
  if (r.ascent == null) totalAscent(r.coords).then((a) => { r.ascent = a; if (state.route === r) $('r-up').textContent = a; }).catch(() => { if (state.route === r) $('r-up').textContent = '–'; });

  const pois = (r.pois || []).slice(0, 10);
  $('r-pois').textContent = '';
  if (r.stop) {
    L.marker(r.stop.p, { icon: emojiIcon(r.stop.icon), title: r.stop.name, zIndexOffset: 1000 }).bindPopup(`${r.stop.icon} ${r.stop.name} (stopp)`).addTo(layers.poi);
    const chip = document.createElement('span'); chip.className = 'poi'; chip.style.fontWeight = '600';
    chip.textContent = `${r.stop.icon} ${r.stop.name} · stopp`; $('r-pois').appendChild(chip);
  }
  for (const p of pois) {
    L.marker(p.p, { icon: emojiIcon(p.icon), title: p.name || p.label }).bindPopup(`${p.icon} ${p.name || p.label}`).addTo(layers.poi);
    const chip = document.createElement('span'); chip.className = 'poi'; chip.textContent = `${p.icon} ${p.name || p.label}`;
    $('r-pois').appendChild(chip);
  }
  $('r-pois-wrap').hidden = !pois.length && !r.stop;
  renderSights(r); loadSights(r);

  updateFavButton();
  const links = mapLinks(r);
  $('lnk-google').href = links.google; $('lnk-apple').href = links.apple;
  $('result').hidden = false;
}

function viaPoints(coords, n) {
  const total = GEO.length(coords), out = []; let acc = 0, next = total / (n + 1);
  for (let i = 1; i < coords.length - 1 && out.length < n; i++) {
    acc += GEO.dist(coords[i - 1], coords[i]);
    if (acc >= next) { out.push(coords[i]); next += total / (n + 1); }
  }
  return out;
}
function mapLinks(r) {
  const s = r.coords[0], e = r.coords[r.coords.length - 1];
  const g = viaPoints(r.coords, 8);
  const google = `https://www.google.com/maps/dir/?api=1&origin=${ll(s)}&destination=${ll(e)}&travelmode=walking&waypoints=${g.map(ll).join('%7C')}`;
  const a = viaPoints(r.coords, 6);
  const apple = `https://maps.apple.com/?saddr=${ll(s)}&daddr=${[...a, e].map(ll).join('+to:')}&dirflg=w`;
  return { google, apple };
}

function shareUrl(coords) {
  return location.origin + location.pathname + '#leid=' + encodeURIComponent(GEO.encode(GEO.simplify(coords, 4)));
}
$('btn-share').onclick = async () => {
  if (!state.route) return;
  const url = shareUrl(state.route.coords);
  const text = `Spölur: ${fmtKm(state.route.dist)} km ${state.mode === 'loop' ? 'hringur' : 'leið'}`;
  if (navigator.share) { try { await navigator.share({ title: 'Gönguleið', text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); showMsg('Hlekkur á leiðina er kominn á klippiborðið.'); }
  catch { const ta = $('backup'); setTab('log'); ta.hidden = false; ta.value = url; ta.select(); showMsg('Afritaðu hlekkinn.'); }
};

function toGpx(coords, name, times) {
  const pts = coords.map((p, i) => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}">${times?.[i] ? `<time>${times[i]}</time>` : ''}</trkpt>`).join('');
  const esc = (s) => s.replace(/[<&>]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Spölur" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(name)}</name><trkseg>${pts}</trkseg></trk></gpx>`;
}
function downloadText(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
$('btn-gpx').onclick = () => {
  if (!state.route) return;
  const name = `Spölur ${fmtKm(state.route.dist)} km`;
  downloadText(toGpx(state.route.coords, name), `spolur-${new Date().toISOString().slice(0, 10)}.gpx`, 'application/gpx+xml');
};

/* =========================================================
 * Hafna leið og uppáhaldsleiðir
 * ========================================================= */
$('btn-reject').onclick = () => {
  const r = state.route; if (!r || state.track) return;
  if (r.favId) return showMsg('Þetta er uppáhaldsleið. Taktu hana úr uppáhaldi fyrst ef þú vilt hafna henni.', true);
  state.rejected.unshift(GEO.encode(GEO.simplify(r.coords, 10)));
  state.rejected = state.rejected.slice(0, 40); saveRejected(); renderLog();
  $('shared-banner').hidden = true;
  if (!state.start || (state.mode === 'loop' && !targetMeters())) { resetRoute(); return showMsg('Leið hafnað. Appið stingur ekki upp á henni aftur.'); }
  showMsg('Leið hafnað. Finn aðra…'); generate();
};
$('btn-forget-rejected').onclick = () => { state.rejected = []; saveRejected(); renderLog(); showMsg('Höfnuðum leiðum gleymt.'); };

function favName(dist, mode) {
  const place = /^(Staðsetningin mín|Valinn staður á korti|Sameiginleg leið|Uppáhaldsleið|)$/.test($('start-input').value.trim()) ? '' : ` frá ${$('start-input').value.trim()}`;
  return `${fmtKm(dist)} km ${mode === 'dest' ? 'leið' : 'hringur'}${place}`;
}
function addFav(coords, dist, mode, name) {
  const fav = { id: 'f' + Date.now().toString(36), name: name || favName(dist, mode), enc: GEO.encode(GEO.simplify(coords, 3)), dist, mode, created: new Date().toISOString() };
  state.favs.unshift(fav); saveFavs(); renderFavs();
  return fav;
}
function updateFavButton() {
  const on = !!(state.route?.favId && state.favs.some((f) => f.id === state.route.favId));
  $('btn-fav').textContent = on ? '★ Í uppáhaldi' : '☆ Uppáhald';
  $('btn-fav').classList.toggle('on', on);
}
$('btn-fav').onclick = () => {
  const r = state.route; if (!r) return;
  if (r.favId && state.favs.some((f) => f.id === r.favId)) {
    state.favs = state.favs.filter((f) => f.id !== r.favId); r.favId = null; saveFavs(); renderFavs(); updateFavButton();
    return showMsg('Tekin úr uppáhaldi.');
  }
  r.favId = addFav(r.coords, r.dist, state.mode).id; updateFavButton();
  showMsg('Komin í uppáhald. Hún birtist efst á flipanum Ný leið.');
};
function renderFavs() {
  const list = $('fav-list'); list.textContent = '';
  $('fav-wrap').hidden = !state.favs.length;
  for (const f of state.favs) {
    const times = state.walks.filter((w) => w.favId === f.id).length;
    const row = document.createElement('div'); row.className = 'fav';
    row.innerHTML = '<div class="info"><div class="t"></div><div class="m"></div></div><button class="btn sm" data-a="go">Ganga aftur</button><button class="icon-btn" data-a="ren" title="Endurnefna">✎</button><button class="icon-btn" data-a="del" title="Taka úr uppáhaldi">✕</button>';
    row.querySelector('.t').textContent = f.name;
    row.querySelector('.m').textContent = `${fmtKm(f.dist)} km · ${times ? `gengin ${times} ${times === 1 ? 'sinni' : 'sinnum'}` : 'ekki gengin enn'}`;
    row.querySelector('[data-a=go]').onclick = () => {
      showSavedRoute(GEO.decode(f.enc), `⭐ ${f.name}. Ýttu á „Byrja að ganga" til að fá leiðsögn.`, f.id);
      document.querySelector('.sheet').scrollTo({ top: 0, behavior: 'smooth' });
    };
    row.querySelector('[data-a=ren]').onclick = () => {
      const info = row.querySelector('.info'), inp = document.createElement('input');
      inp.value = f.name; inp.setAttribute('aria-label', 'Nafn leiðar'); info.replaceChildren(inp); inp.focus(); inp.select();
      const done = () => { const v = inp.value.trim(); if (v) { f.name = v; saveFavs(); } renderFavs(); };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = ''; inp.blur(); } });
      inp.addEventListener('blur', done);
    };
    const del = row.querySelector('[data-a=del]');
    del.onclick = () => {
      if (!del.classList.contains('danger')) { del.classList.add('danger'); del.textContent = 'Fjarlægja?'; setTimeout(() => { del.classList.remove('danger'); del.textContent = '✕'; }, 3000); return; }
      state.favs = state.favs.filter((x) => x.id !== f.id); saveFavs(); renderFavs(); updateFavButton(); renderLog();
    };
    list.appendChild(row);
  }
}

/** Sýnir vistaða leið (uppáhald eða deilda) sem núverandi leið. */
function showSavedRoute(coords, banner, favId = null) {
  const label = favId ? 'Uppáhaldsleið' : 'Sameiginleg leið';
  if (state.track) return;
  const loop = GEO.dist(coords[0], coords[coords.length - 1]) < 150;
  document.querySelector(`#seg-mode [data-mode=${loop ? 'loop' : 'dest'}]`).click();
  setStart(coords[0], label);
  if (!loop) setDest(coords[coords.length - 1], label);
  const r = analyze({ coords, dist: GEO.length(coords), steps: [], err: 0, favId }, visited());
  state.route = r; drawRoute(r);
  const b = $('shared-banner'); b.textContent = banner; b.hidden = false;
  showMsg('');
}

/* =========================================================
 * Raddleiðsögn
 * ========================================================= */
const MOD = {
  left: 'Beygðu til vinstri', right: 'Beygðu til hægri', 'slight left': 'Haltu til vinstri', 'slight right': 'Haltu til hægri',
  'sharp left': 'Taktu krappa beygju til vinstri', 'sharp right': 'Taktu krappa beygju til hægri', straight: 'Haltu beint áfram', uturn: 'Snúðu við',
};
function navSteps(steps) {
  return (steps || []).filter((s, i, a) => {
    if (s.type === 'depart') return i === 0;
    if (s.type === 'arrive') return i === a.length - 1;
    if (['continue', 'new name', 'notification'].includes(s.type) && (!s.modifier || s.modifier === 'straight')) return false;
    if (s.type === 'turn' && s.modifier === 'straight') return false;
    return true;
  });
}
function instruction(s) {
  let t;
  if (s.type === 'arrive') return state.mode === 'loop' ? 'Þú ert aftur á upphafsstað' : 'Þú ert á leiðarenda';
  if (s.type === 'depart') t = 'Leggðu af stað';
  else if (s.type === 'roundabout' || s.type === 'rotary') t = s.exit ? `Í hringtorginu, taktu ${s.exit}. afrein` : 'Farðu í gegnum hringtorgið';
  else t = MOD[s.modifier] || 'Haltu áfram';
  return s.name ? `${t}, ${s.name}` : t;
}
let isVoice = null;
function speak(text) {
  if (!$('chk-voice').checked || !('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'is-IS';
    isVoice ??= speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('is')) || null;
    if (isVoice) u.voice = isVoice;
    speechSynthesis.speak(u);
  } catch {}
  try { navigator.vibrate?.(150); } catch {}
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { isVoice = null; };

function startNav(r) {
  const steps = navSteps(r.steps);
  state.nav = { steps, idx: steps[0]?.type === 'depart' ? 1 : 0, pre: new Set(), off: 0, offWarned: false, cells: GEO.cellsOf(r.coords, 1) };
  if (steps.length) speak(instruction(steps[0]) + (steps[1] ? `. Síðan: ${instruction(steps[1])}` : ''));
  showNext();
}
function onNavPosition(p) {
  const n = state.nav; if (!n) return;
  // Utan leiðar?
  if (!n.cells.has(GEO.cellKey(p))) { if (++n.off >= 3 && !n.offWarned) { n.offWarned = true; speak('Þú ert ekki lengur á leiðinni.'); } }
  else { n.off = 0; n.offWarned = false; }
  // Ef notandinn er kominn að einhverri af næstu beygjum, hoppa þangað
  for (let j = n.idx; j < Math.min(n.steps.length, n.idx + 3); j++) {
    if (GEO.dist(p, n.steps[j].loc) <= 25) { speak(instruction(n.steps[j])); n.idx = j + 1; break; }
  }
  const s = n.steps[n.idx];
  if (s && !n.pre.has(n.idx)) {
    const d = GEO.dist(p, s.loc);
    if (d <= 130 && d >= 50) { n.pre.add(n.idx); speak(`Eftir ${Math.round(d / 10) * 10} metra: ${instruction(s)}`); }
  }
  showNext(p);
}
function showNext(p) {
  const n = state.nav, el = $('nav-next');
  if (!n || !n.steps.length) { el.hidden = true; return; }
  const s = n.steps[n.idx];
  if (!s) { el.textContent = '🏁 Leiðarenda náð'; el.hidden = false; return; }
  el.textContent = '';
  const small = document.createElement('small'); small.textContent = p ? `Eftir ${Math.round(GEO.dist(p, s.loc) / 10) * 10} m` : 'Næst';
  el.append(small, document.createTextNode(instruction(s)));
  el.hidden = false;
}

/* =========================================================
 * Skráning á göngu (GPS)
 * ========================================================= */
let wakeLock = null;
/** Heldur skjánum kveiktum. Kerfið sleppir lásnum þegar appið fer af skjánum, svo það þarf að biðja aftur. */
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock.request('screen'); return true; } catch { wakeLock = null; return false; }
}
function trackWarn(text) { const w = $('t-warn'); w.hidden = !text; w.textContent = text || ''; }

/* Gangan er geymd í símanum jafnóðum. Ef síminn lokar appinu (t.d. í lás eða bakgrunni)
 * er hægt að halda áfram eða vista hana næst þegar appið er opnað. */
const TRACK_KEY = 'hverfishringur.track.v1';
function saveTrackDraft(now = false) {
  const t = state.track; if (!t || t.coords.length < 1) return;
  if (!now && Date.now() - (t.savedAt || 0) < 5000) return;
  t.savedAt = Date.now();
  try { localStorage.setItem(TRACK_KEY, JSON.stringify({ coords: t.coords, times: t.times, startedAt: t.startedAt, wx: t.wx, free: !!t.free, route: t.routeInfo || null })); } catch {}
}
const clearTrackDraft = () => { try { localStorage.removeItem(TRACK_KEY); } catch {} };

/** Byrjar GPS-skráningu. r = leiðin sem á að ganga, eða null fyrir frjálsa göngu (engin leið, bara stig).
 *  `resume`: geymd ganga sem haldið er áfram með (eftir að síminn lokaði appinu). */
async function beginTrack(r, resume = null) {
  if (!navigator.geolocation) return showMsg('Tækið styður ekki staðsetningu.', true);
  // Raddleiðsögn og hljóð þurfa að byrja beint úr smellinum (iOS krefst þess)
  unlockAudio();
  for (const s of r?.sights || []) s.passed = false;
  $('sight-now').hidden = true;
  const free = r ? null : { sights: [], titles: new Set(), lookedAt: null, looking: false };
  if (r?.steps?.length) startNav(r); else { state.nav = null; speak(resume ? 'Held áfram að skrá gönguna.' : free ? 'Góða ferð. Ég skrái gönguna og tel stigin.' : 'Góða ferð'); }
  const coords0 = resume ? resume.coords.slice() : [];
  state.track = { coords: coords0, times: resume ? resume.times.slice() : [], startedAt: resume?.startedAt || Date.now(), wx: resume ? resume.wx : weatherNow(), watch: null, timer: null, free,
    kmSaid: Math.floor(GEO.length(coords0) / 1000), onNew: null, ptsAt: 0,
    routeInfo: r ? { enc: GEO.encode(GEO.simplify(r.coords, 3)), dist: r.dist, favId: r.favId || null, stop: r.stop?.name || null } : null,
    line: L.polyline(coords0, { color: css('--walked'), weight: 5 }).addTo(layers.track) };
  let first = true;
  state.track.watch = navigator.geolocation.watchPosition((pos) => {
    if (!state.track || pos.coords.accuracy > 40) return; // hunsa ónákvæmar mælingar
    const p = [pos.coords.latitude, pos.coords.longitude], c = state.track.coords;
    layers.me.clearLayers(); L.marker(p, { icon: dot(css('--walked'), 14) }).addTo(layers.me);
    if (free && first) { first = false; map.setView(p, 16); }
    onNavPosition(p);
    if (free) freeWalkPosition(p);
    checkSights(p);
    if (c.length && GEO.dist(c[c.length - 1], p) < 5) return;
    c.push(p); state.track.times.push(Date.now()); state.track.line.addLatLng(p);
    saveTrackDraft();
  }, () => showMsg('Missti samband við GPS.', true), { enableHighAccuracy: true });
  state.track.timer = setInterval(updateTrack, 1000);
  saveTrackDraft(true);
  trackWarn(await keepAwake() ? '' : '⚠ Síminn leyfir appinu ekki að halda skjánum kveiktum. Skráningin stöðvast ef síminn læsist, svo stilltu sjálfvirkan skjálás á „Aldrei" á meðan þú gengur (Stillingar → Skjár og birta → Sjálfvirkur lás).');
  $('result').hidden = true; $('tracking').hidden = false;
  $('t-pts-wrap').hidden = false; $('t-pts').textContent = '0';
  $('free-hint').hidden = !free;
  $('view-plan').classList.toggle('free-walk', !!free);
  if (free) { $('free-hint').textContent = 'Gakktu hvert sem þú vilt. Götur sem þú hefur aldrei gengið gefa tvöföld stig.'; document.querySelector('.sheet').scrollTop = 0; }
  showMsg(resume ? `Held áfram með gönguna (${fmtKm(GEO.length(coords0))} km komnir).` : 'Góða ferð! Hafðu appið opið og skjáinn kveiktan meðan þú gengur.');
  // Deildar leiðir hafa engar beygjuleiðbeiningar; sækja þær eftir á
  if (r && !r.steps?.length) {
    try { const rr = await osrmRoute([r.coords[0], ...viaPoints(r.coords, 12), r.coords[r.coords.length - 1]]); r.steps = rr.steps; if (state.track) startNav(r); } catch {}
  }
}
$('btn-start').onclick = () => { if (state.route) beginTrack(state.route); };
$('btn-free').onclick = () => beginTrack(null);

// Appið fer af skjánum (læstur sími, annað app): geyma gönguna strax. Kemur aftur: kveikja aftur á
// skjávörninni og segja frá ef GPS-skráningin var í hléi.
document.addEventListener('visibilitychange', async () => {
  const t = state.track; if (!t) return;
  if (document.visibilityState === 'hidden') { t.hiddenAt = Date.now(); saveTrackDraft(true); return; }
  const away = t.hiddenAt ? Date.now() - t.hiddenAt : 0; t.hiddenAt = null;
  await keepAwake();
  if (away > 30000) {
    const min = Math.max(1, Math.round(away / 60000));
    trackWarn(`⚠ Appið var ekki opið í ${min} mín, svo GPS-skráningin var líklega í hléi. Kaflinn frá þeim tíma er tengdur með beinni línu. Hafðu appið opið og skjáinn kveiktan til að fá allt skráð.`);
  }
});
window.addEventListener('pagehide', () => saveTrackDraft(true));

/** Ganga sem var í gangi þegar appið lokaðist: halda áfram, vista eða henda. */
function checkTrackDraft() {
  let d = null; try { d = JSON.parse(localStorage.getItem(TRACK_KEY)); } catch {}
  if (!d || !Array.isArray(d.coords) || !Array.isArray(d.times)) return clearTrackDraft();
  if (d.coords.length < 2) return clearTrackDraft();
  const km = fmtKm(GEO.length(d.coords)), last = d.times[d.times.length - 1] || d.startedAt;
  const fresh = Date.now() - last < 3 * 3600e3; // eldri en 3 klst: ekki í boði að halda áfram
  const saveIt = () => {
    clearTrackDraft();
    addWalk({ coords: d.coords, dist: GEO.length(d.coords), ptsDist: Math.round(walkingDist(d.coords, d.times)), seconds: Math.round((last - d.startedAt) / 1000), tracked: true,
      date: new Date(d.startedAt).toISOString(), ...(d.free ? { mode: 'free' } : {}), favId: d.route?.favId || undefined, sights: [], wx: d.wx, stop: d.route?.stop || undefined });
  };
  if (fresh && confirm(`Þú varst í miðri göngu (${km} km) þegar appið lokaðist. Viltu halda áfram að skrá hana?`)) {
    let r = null;
    if (!d.free && d.route?.enc) {
      r = { coords: GEO.decode(d.route.enc), dist: d.route.dist, favId: d.route.favId || undefined, stop: d.route.stop ? { name: d.route.stop } : null, steps: [], sights: [] };
      state.route = r;
      L.polyline(r.coords, { color: css('--route'), weight: 5, opacity: 0.7 }).addTo(layers.route);
    }
    setTab('plan'); beginTrack(r, d);
  } else if (confirm(`Viltu vista gönguna (${km} km) eins og hún var þegar appið lokaðist?`)) saveIt();
  else clearTrackDraft();
}

/** Frjáls ganga: segir frá nýjum götum og sækir áhugaverða staði í kring jafnóðum. */
function freeWalkPosition(p) {
  const t = state.track, f = t.free;
  // Ný gata? (reitur sem notandinn hefur aldrei gengið um)
  const isNew = !visited().has(GEO.cellKey(p));
  if (isNew !== t.onNew) {
    if (isNew && t.onNew === false) { $('free-hint').textContent = '✨ Ný gata! Hér færðu tvöföld stig.'; speak('Ný gata. Tvöföld stig.'); }
    else if (isNew) $('free-hint').textContent = '✨ Þú ert á nýjum slóðum – tvöföld stig.';
    else $('free-hint').textContent = 'Þú hefur gengið hér áður. Finndu götu sem þú þekkir ekki til að fá tvöföld stig.';
    t.onNew = isNew;
  }
  // Áhugaverðir staðir í kring: leita aftur þegar komið er 300 m frá síðustu leit
  if (!f.looking && (!f.lookedAt || GEO.dist(f.lookedAt, p) > 300)) {
    f.looking = true; f.lookedAt = p;
    findSights(null, p).then((list) => {
      for (const s of list) {
        if (f.titles.has(s.title)) continue;
        f.titles.add(s.title); f.sights.push({ ...s, trig: 15 });
        L.marker(s.p, { icon: emojiIcon('📖'), title: s.title }).bindPopup(`📖 ${s.title}`).addTo(layers.track);
      }
    }).catch(() => {}).finally(() => { f.looking = false; });
  }
}
/** Stig sem gangan gæfi ef henni lyki núna. */
function livePoints(t) {
  const pts = GEO.resample(t.coords, 20), v = visited();
  let fresh = 0; for (const q of pts) if (!v.has(GEO.cellKey(q))) fresh++;
  return walkPoints({ dist: GEO.length(t.coords), ptsDist: walkingDist(t.coords, t.times), novelty: fresh / Math.max(1, pts.length), date: new Date(t.startedAt).toISOString(), wx: t.wx }).total;
}
function updateTrack() {
  const t = state.track; if (!t) return;
  const sec = Math.floor((Date.now() - t.startedAt) / 1000), d = GEO.length(t.coords);
  $('t-km').textContent = (d / 1000).toFixed(2).replace('.', ',');
  $('t-time').textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  $('t-pace').textContent = sec > 30 ? fmt1(d / 1000 / (sec / 3600)) : '–';
  if (t.coords.length > 1 && t.coords.length !== t.ptsAt) { t.ptsAt = t.coords.length; t.pts = livePoints(t); $('t-pts').textContent = fmtInt(t.pts); }
  // Hver heill kílómetri: segja frá stigunum (hvatning)
  const km = Math.floor(d / 1000);
  if (km > t.kmSaid) { t.kmSaid = km; speak(`${km} ${km % 10 === 1 && km % 100 !== 11 ? 'kílómetri' : 'kílómetrar'}. Þú ert með ${fmtInt(t.pts || 0)} stig.`); }
}
function stopTrack() {
  const t = state.track; if (!t) return null;
  navigator.geolocation.clearWatch(t.watch); clearInterval(t.timer);
  try { wakeLock?.release(); } catch {} wakeLock = null;
  clearTrackDraft(); trackWarn('');
  try { speechSynthesis.cancel(); } catch {}
  layers.track.clearLayers(); layers.me.clearLayers();
  state.track = null; state.nav = null; $('tracking').hidden = true; $('nav-next').hidden = true; $('sight-now').hidden = true;
  $('view-plan').classList.remove('free-walk');
  return t;
}
$('btn-cancel').onclick = () => { stopTrack(); $('result').hidden = !state.route; showMsg(''); };
$('btn-finish').onclick = () => {
  const t = stopTrack();
  if (!t || t.coords.length < 2) { $('result').hidden = !state.route; return showMsg(t?.free ? 'Of fáir GPS punktar til að vista. Gakktu aðeins lengra næst.' : 'Of fáir GPS punktar til að vista. Þú getur notað „Ég gekk þessa leið" í staðinn.', true); }
  // Vista staðina sem gengið var framhjá (eða sem eru nálægt GPS-ferlinum)
  const r = t.free ? null : state.route;
  const passed = ((t.free || r)?.sights || []).filter((s) => s.passed || t.coords.some((c) => GEO.dist(c, s.p) < 60));
  addWalk({ coords: t.coords, dist: GEO.length(t.coords), ptsDist: Math.round(walkingDist(t.coords, t.times)), seconds: Math.round((Date.now() - t.startedAt) / 1000), tracked: true, date: new Date(t.startedAt).toISOString(), ...(t.free ? { mode: 'free' } : {}), favId: r?.favId, sights: sightsForWalk(passed), wx: t.wx, stop: r?.stop?.name || undefined });
};
$('btn-markdone').onclick = () => {
  if (!state.route) return;
  const sec = Math.round(state.route.dist / 1000 / parseFloat($('in-pace').value) * 3600);
  addWalk({ coords: state.route.coords, dist: state.route.dist, seconds: sec, tracked: false, noPts: true, date: new Date(Date.now() - sec * 1000).toISOString(), favId: state.route.favId, sights: sightsForWalk(state.route.sights), wx: weatherNow(), stop: state.route.stop?.name || undefined });
};

/* =========================================================
 * Ferðir
 * ========================================================= */
function makeWalk(w) {
  const coords = GEO.simplify(w.coords, 3).map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]);
  let fresh = 0; const pts = GEO.resample(coords, 20), v = visited();
  for (const p of pts) if (!v.has(GEO.cellKey(p))) fresh++;
  return { id: w.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6), mode: w.mode || state.mode, source: w.source || 'app', name: w.name || '', ...w, coords, novelty: fresh / Math.max(1, pts.length) };
}
/** Nöfn gatna sem teljast gengnar (helmingur eða meira), bara út frá GPS-skráðum ferðum. */
const streetNamesDone = () => (AREA.streets.size ? new Set(AREA.coverage(visitedPts(), null, false).names.filter((n) => n.f >= 0.5).map((n) => n.name)) : null);
function addWalk(w) {
  const before = badgeState(), scoreBefore = scoreState();
  const namesBefore = w.tracked ? streetNamesDone() : null;
  const walk = makeWalk(w);
  state.walks.unshift(walk);
  state.walks.sort((a, b) => b.date.localeCompare(a.date));
  forgetShown(); resetRoute(); walksChanged();
  const after = badgeState(), scoreAfter = scoreState();
  const gained = BADGES.filter((b) => b.test(after) && !b.test(before));
  // Stig fyrir ferðina, með sundurliðun
  const p = walkPoints(walk), extra = [];
  if (p.explore) extra.push(`${p.explore} fyrir nýjar götur`);
  if (p.mult > 1) extra.push(`×${String(p.mult).replace('.', ',')} fyrir ${p.streak} daga í röð`);
  if (p.iceland) extra.push(`${p.iceland} Íslandsbónus 🌧️`);
  const doneNow = scoreAfter.challenges.filter((c, i) => c.done && !scoreBefore.challenges[i]?.done);
  const levelUp = scoreAfter.title.i > scoreBefore.title.i;
  const fast = walk.dist - countedDist(walk);
  if (walk.noPts) return showMsg(`Vistað í söguna: ${fmtKm(walk.dist)} km. Engin stig, því gangan var ekki skráð með GPS. Ýttu á „Byrja að ganga" næst til að fá stig.`);
  if (walk.tracked) {
    const namesAfter = namesBefore && streetNamesDone();
    const newStreets = namesAfter ? [...namesAfter].filter((n) => !namesBefore.has(n)) : [];
    showMsg('');
    showSummary(walk, { p, extra, fast, doneNow, levelUp, title: scoreAfter.title, gained, newStreets });
  } else showMsg(`Vistað: ${fmtKm(walk.dist)} km, þar af ${Math.round(walk.novelty * 100)}% nýjar slóðir. ` +
    `🏅 +${p.total} stig${extra.length ? ` (${extra.join(', ')})` : ''}.` +
    (fast > 100 ? ` ${fmtKm(fast)} km voru farnir hraðar en 20 km/klst og gefa ekki stig.` : '') +
    (doneNow.length ? ` Áskorun kláruð: ${doneNow.map((c) => c.icon + ' ' + c.label).join(', ')} (+${CHALLENGE_BONUS * doneNow.length} stig)!` : '') +
    (levelUp ? ` Nýr titill: ${scoreAfter.title.cur[1]} ${scoreAfter.title.cur[2]}!` : '') +
    (gained.length ? ` Nýr áfangi: ${gained.map((b) => b.icon + ' ' + b.name).join(', ')}!` : ''));
  if (levelUp) speak(`Til hamingju! Nýr titill: ${scoreAfter.title.cur[2]}`);
  else if (doneNow.length) speak('Til hamingju! Þú kláraðir áskorun vikunnar.');
  else if (gained.length) speak(`Til hamingju! Nýr áfangi: ${gained[0].name}`);
}

/* =========================================================
 * Samantekt eftir göngu (og mynd til að deila, ef vill)
 * ========================================================= */
function fmtDuration(sec) {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} klst ${m % 60} mín` : `${m} mín`;
}
let lastSummary = null;
function summaryLines(walk, s) {
  const out = [];
  out.push(`🏅 +${fmtInt(s.p.total)} stig${s.extra.length ? ` (${s.extra.join(', ')})` : ''}`);
  if (s.newStreets.length) out.push(`🆕 ${s.newStreets.length === 1 ? 'Ný gata' : `${s.newStreets.length} nýjar götur`}: ${s.newStreets.slice(0, 5).join(', ')}${s.newStreets.length > 5 ? '…' : ''}`);
  if (walk.sights?.length) out.push(`📖 Gekkst framhjá ${nWord(walk.sights.length, 'áhugaverðum stað', 'áhugaverðum stöðum')}`);
  if (walk.stop) out.push(`☕ Stopp: ${walk.stop}`);
  if (s.doneNow.length) out.push(`✅ Áskorun kláruð: ${s.doneNow.map((c) => c.label).join(', ')} (+${CHALLENGE_BONUS * s.doneNow.length} stig)`);
  if (s.levelUp) out.push(`⭐ Nýr titill: ${s.title.cur[1]} ${s.title.cur[2]}`);
  for (const b of s.gained) out.push(`${b.icon} Nýr áfangi: ${b.name}`);
  if (s.fast > 100) out.push(`🚗 ${fmtKm(s.fast)} km voru farnir hraðar en 20 km/klst og gefa ekki stig`);
  return out;
}
function showSummary(walk, s) {
  lastSummary = { walk, s };
  const kmh = walk.seconds > 0 ? (walk.dist / 1000) / (walk.seconds / 3600) : 0;
  $('sum-date').textContent = new Date(walk.date).toLocaleString('is-IS', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const stats = [[fmtKm(walk.dist), 'km'], [fmtDuration(walk.seconds), 'tími'], [kmh ? fmt1(kmh) : '–', 'km/klst'], [`${Math.round(walk.novelty * 100)}%`, 'nýjar slóðir']];
  const box = $('sum-stats'); box.textContent = '';
  for (const [v, l] of stats) { const d = document.createElement('div'); d.className = 'stat'; d.innerHTML = '<b></b><span></span>'; d.querySelector('b').textContent = v; d.querySelector('span').textContent = l; box.appendChild(d); }
  const ul = $('sum-list'); ul.textContent = '';
  for (const t of summaryLines(walk, s)) { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); }
  $('summary').hidden = false;
  setTimeout(() => $('summary').scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
}
$('sum-close').onclick = () => { $('summary').hidden = true; };
/** Teiknar samantektina sem mynd (1080×1350) með leiðinni. */
function summaryImage(walk, s) {
  const W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), F = 'Inter, system-ui, sans-serif', D = '"Space Grotesk", Inter, system-ui, sans-serif';
  g.fillStyle = '#16130e'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#ffc861'; g.font = `700 44px ${D}`; g.fillText('Spölur', 60, 95);
  g.fillStyle = '#ab9f8b'; g.font = `400 30px ${F}`; g.fillText(new Date(walk.date).toLocaleDateString('is-IS', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), 60, 145);
  // Leiðin
  const box = { x: 60, y: 190, w: W - 120, h: 620 };
  g.fillStyle = '#201b14'; g.beginPath(); g.roundRect?.(box.x, box.y, box.w, box.h, 28); g.fill();
  const pts = walk.coords; if (pts.length > 1) {
    const k = Math.cos(pts[0][0] * Math.PI / 180), xs = pts.map((p) => p[1] * k), ys = pts.map((p) => -p[0]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const pad = 60, sc = Math.min((box.w - 2 * pad) / ((x1 - x0) || 1e-9), (box.h - 2 * pad) / ((y1 - y0) || 1e-9));
    const ox = box.x + (box.w - (x1 - x0) * sc) / 2, oy = box.y + (box.h - (y1 - y0) * sc) / 2;
    const P = (i) => [ox + (xs[i] - x0) * sc, oy + (ys[i] - y0) * sc];
    g.strokeStyle = '#ff7a4d'; g.lineWidth = 12; g.lineJoin = g.lineCap = 'round';
    g.beginPath(); pts.forEach((_, i) => { const [x, y] = P(i); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    for (const [i, col] of [[0, '#6aa5ff'], [pts.length - 1, '#ffc861']]) { const [x, y] = P(i); g.fillStyle = col; g.beginPath(); g.arc(x, y, 16, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 5; g.stroke(); }
  }
  // Tölur
  const kmh = walk.seconds > 0 ? (walk.dist / 1000) / (walk.seconds / 3600) : 0;
  const stats = [[fmtKm(walk.dist), 'km'], [fmtDuration(walk.seconds), 'tími'], [kmh ? fmt1(kmh) : '–', 'km/klst'], [`+${fmtInt(s.p.total)}`, 'stig']];
  stats.forEach(([v, l], i) => {
    const x = 60 + (i % 2) * 490, y = 880 + Math.floor(i / 2) * 150;
    g.fillStyle = '#f2ece1'; g.font = `700 68px ${D}`; g.fillText(v, x, y + 60);
    g.fillStyle = '#ab9f8b'; g.font = `400 30px ${F}`; g.fillText(l, x, y + 105);
  });
  g.fillStyle = '#f2ece1'; g.font = `500 32px ${F}`;
  const extra = s.newStreets.length ? `🆕 ${s.newStreets.length === 1 ? 'Ný gata' : `${s.newStreets.length} nýjar götur`}: ${s.newStreets.slice(0, 3).join(', ')}` : `${Math.round(walk.novelty * 100)}% nýjar slóðir`;
  let t = extra; while (g.measureText(t).width > W - 120 && t.length > 5) t = t.slice(0, -2) + '…';
  g.fillText(t, 60, 1215);
  g.fillStyle = '#ab9f8b'; g.font = `400 26px ${F}`; g.fillText('smk5bbgrmh-netizen.github.io/spolur', 60, 1290);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}
$('sum-share').onclick = async () => {
  if (!lastSummary) return;
  const { walk, s } = lastSummary;
  try {
    const blob = await summaryImage(walk, s), name = `spolur-ganga-${walk.date.slice(0, 10)}.png`;
    const file = new File([blob], name, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: 'Gangan mín í Spöli' });
    else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
  } catch (e) { if (e?.name !== 'AbortError') showMsg('Tókst ekki að búa til myndina.', true); }
};

/* =========================================================
 * Tölfræði og áfangar
 * ========================================================= */
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
function mondayOf(d) { const m = new Date(d); m.setHours(0, 0, 0, 0); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return m; }
function streaks(walks = state.walks) {
  const days = new Set(walks.map((w) => dayKey(new Date(w.date))));
  let current = 0; const d = new Date();
  if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);
  while (days.has(dayKey(d))) { current++; d.setDate(d.getDate() - 1); }
  const sorted = [...new Set(walks.map((w) => { const x = new Date(w.date); x.setHours(0, 0, 0, 0); return x.getTime(); }))].sort((a, b) => a - b);
  let best = 0, run = 0, prev = null;
  for (const t of sorted) { run = prev != null && Math.round((t - prev) / 864e5) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = t; }
  return { current, best };
}
let lastCoverage = null;
/** Áfangar fást bara fyrir ferðir sem gefa stig (GPS-skráðar), ekki „vistað án GPS". */
function badgeState() {
  const ws = state.walks.filter((w) => countedDist(w) > 0);
  const km = ws.reduce((s, w) => s + countedDist(w), 0) / 1000;
  const hours = ws.map((w) => new Date(w.date).getHours());
  if (AREA.streets.size) lastCoverage = AREA.coverage(visitedPts(), null, false);
  const cov = lastCoverage;
  return {
    count: ws.length, km, best: streaks(ws).best,
    longest: Math.max(0, ...ws.map((w) => countedDist(w) / 1000)),
    early: hours.some((h) => h < 7), late: hours.some((h) => h >= 22),
    explorer: ws.some((w) => w.novelty >= 0.8 && w.dist >= 2000),
    streets: cov?.namedDone || 0, pct: cov?.pct || 0,
    stepsDay: (() => { const m = new Map(); for (const w of ws) { const k = dayKey(new Date(w.date)); m.set(k, (m.get(k) || 0) + walkSteps(w)); } return Math.max(0, ...m.values()); })(),
  };
}
const BADGES = [
  { icon: '👟', name: 'Fyrsta ferðin', test: (s) => s.count >= 1 },
  { icon: '🔟', name: '10 km samtals', test: (s) => s.km >= 10 },
  { icon: '🏅', name: '50 km samtals', test: (s) => s.km >= 50 },
  { icon: '🏆', name: '100 km samtals', test: (s) => s.km >= 100 },
  { icon: '🏃', name: '10 km í einni ferð', test: (s) => s.longest >= 10 },
  { icon: '👣', name: '10.000 skref á einum degi', test: (s) => s.stepsDay >= 10000 },
  { icon: '🔥', name: '3 dagar í röð', test: (s) => s.best >= 3 },
  { icon: '⚡', name: '7 dagar í röð', test: (s) => s.best >= 7 },
  { icon: '🔍', name: 'Landkönnuður: 80% nýtt', test: (s) => s.explorer },
  { icon: '🗺️', name: '25 götur gengnar', test: (s) => s.streets >= 25 },
  { icon: '🧭', name: '100 götur gengnar', test: (s) => s.streets >= 100 },
  { icon: '🧩', name: '25% af svæðinu', test: (s) => s.pct >= 0.25 },
  { icon: '🌟', name: '50% af svæðinu', test: (s) => s.pct >= 0.5 },
  { icon: '👑', name: '75% af svæðinu', test: (s) => s.pct >= 0.75 },
  { icon: '🌅', name: 'Morgunhani: fyrir kl. 7', test: (s) => s.early },
  { icon: '🌙', name: 'Kvöldganga: eftir kl. 22', test: (s) => s.late },
];

/* =========================================================
 * Stigakerfi: göngustig, titlar, dagar í röð, Íslandsbónus og vikulegar áskoranir.
 * Stigin eru alltaf reiknuð út frá vistuðum ferðum, svo þau haldast rétt ef ferð er eytt.
 * ========================================================= */
const PTS_PER_KM = 10, CHALLENGE_BONUS = 50;
const TITLES = [
  [0, '👟', 'Labbakútur'], [100, '🚶', 'Röltari'], [300, '🥾', 'Göngugarpur'], [700, '🧭', 'Hverfiskönnuður'],
  [1500, '🗺️', 'Leiðangursmaður'], [3000, '🦸', 'Hverfishetja'], [6000, '🏔️', 'Goðsögn'],
];
const titleFor = (pts) => { let i = 0; while (i + 1 < TITLES.length && pts >= TITLES[i + 1][0]) i++; return { i, cur: TITLES[i], next: TITLES[i + 1] || null }; };

/** Fjöldi daga í röð sem gengið hefur verið, til og með hverjum degi. */
function streakByDay() {
  const days = [...new Set(state.walks.filter((w) => countedDist(w) > 0).map((w) => { const d = new Date(w.date); d.setHours(0, 0, 0, 0); return d.getTime(); }))].sort((a, b) => a - b);
  const m = new Map(); let run = 0, prev = null;
  for (const t of days) { run = prev != null && Math.round((t - prev) / 864e5) === 1 ? run + 1 : 1; m.set(t, run); prev = t; }
  return m;
}
const dayStart = (date) => { const d = new Date(date); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** Veður sem telst „samt farið út": rok, úrkoma, frost eða myrkur. */
const toughWeather = (wx) => wx && (wx.windy || wx.wet || wx.cold || wx.dark);
function weatherNow() {
  const w = state.weather; if (!w) return null;
  return { windy: !!w.windy, wet: w.code >= 51, cold: w.temp <= 0, dark: !!w.dark };
}
/* ---------- Varnir gegn svindli ----------
 * Stig fást bara fyrir vegalengd sem sannanlega var gengin eða hlaupin:
 *  - ferðir vistaðar án GPS gefa engin stig (noPts)
 *  - kaflar farnir hraðar en 20 km/klst (bíll, strætó, rafhlaupahjól) eru ekki taldir með (ptsDist) */
const MAX_SPEED = 20 / 3.6; // m/s
/** Vegalengd á göngu- eða hlaupahraða, út frá tímastimplum (ms) hvers punkts. */
function walkingDist(coords, times) {
  let d = 0;
  for (let i = 1; i < coords.length; i++) {
    const seg = GEO.dist(coords[i - 1], coords[i]), dt = (times[i] - times[i - 1]) / 1000;
    if (dt > 0 && seg / dt <= MAX_SPEED) d += seg;
  }
  return d;
}
/** Vegalengdin sem gefur stig. Eldri ferðir (fyrir varnirnar) halda sinni vegalengd. */
const countedDist = (w) => (w.noPts ? 0 : Math.min(w.dist, w.ptsDist ?? w.dist));
/** Stig fyrir eina ferð, með sundurliðun. */
function walkPoints(w, streaks = streakByDay()) {
  const km = countedDist(w) / 1000;
  const base = km * PTS_PER_KM, explore = km * PTS_PER_KM * (w.novelty || 0); // nýjar götur gefa tvöföld stig
  const streak = streaks.get(dayStart(w.date)) || 1;
  const mult = streak >= 7 ? 1.5 : streak >= 3 ? 1.2 : 1;
  const iceland = toughWeather(w.wx) ? base * 0.5 : 0;
  const total = Math.round((base + explore) * mult + iceland);
  return { total, base: Math.round(base), explore: Math.round(explore), mult, streak, iceland: Math.round(iceland) };
}

/* ---------- Vikulegar áskoranir ---------- */
const nWord = (n, one, many) => `${fmtInt(n)} ${Math.round(n) % 10 === 1 && Math.round(n) % 100 !== 11 ? one : many}`;
const CHALLENGES = [
  { id: 'km', make: (r) => { const t = [10, 15, 20, 25][Math.floor(r() * 4)]; return { icon: '📏', label: `Gakktu ${t} km í vikunni`, target: t, value: (ws) => ws.reduce((s, w) => s + countedDist(w), 0) / 1000, fmt: (v) => `${fmt1(v)} km` }; } },
  { id: 'new', make: (r) => { const t = [2, 3, 5][Math.floor(r() * 3)]; return { icon: '✨', label: `Gakktu ${t} km um götur sem þú hefur aldrei gengið`, target: t, value: (ws) => ws.reduce((s, w) => s + countedDist(w) * (w.novelty || 0), 0) / 1000, fmt: (v) => `${fmt1(v)} km` }; } },
  { id: 'days', make: (r) => { const t = [3, 4, 5][Math.floor(r() * 3)]; return { icon: '📅', label: `Farðu út ${t} mismunandi daga`, target: t, value: (ws) => new Set(ws.map((w) => dayKey(new Date(w.date)))).size, fmt: (v) => nWord(v, "dagur", "dagar") }; } },
  { id: 'steps', make: (r) => { const t = [30000, 40000, 50000][Math.floor(r() * 3)]; return { icon: '👣', label: `Náðu ${fmtInt(t)} skrefum í vikunni${strideFor(5.5) ? '' : ' (settu inn hæð á Ný leið)'}`, target: t, value: (ws) => ws.reduce((s, w) => s + walkSteps(w) * (countedDist(w) / (w.dist || 1)), 0), fmt: (v) => `${fmtInt(v)} skref` }; } },
  { id: 'stop', make: () => ({ icon: '🥐', label: 'Farðu í göngu með stoppi (bakarí, kaffihús, ísbúð…)', target: 1, value: (ws) => ws.filter((w) => w.stop).length, fmt: (v) => nWord(v, "ferð", "ferðir") }) },
  { id: 'sights', make: (r) => { const t = [3, 5, 8][Math.floor(r() * 3)]; return { icon: '📖', label: `Gakktu framhjá ${t} áhugaverðum stöðum`, target: t, value: (ws) => ws.reduce((s, w) => s + (w.sights?.length || 0), 0), fmt: (v) => nWord(v, "staður", "staðir") }; } },
  { id: 'weather', make: () => ({ icon: '🌧️', label: 'Farðu út í roki, rigningu, frosti eða myrkri', target: 1, value: (ws) => ws.filter((w) => toughWeather(w.wx)).length, fmt: (v) => nWord(v, "ferð", "ferðir") }) },
  { id: 'long', make: (r) => { const t = [5, 7, 10][Math.floor(r() * 3)]; return { icon: '🏃', label: `Farðu ${t} km í einni ferð`, target: t, value: (ws) => Math.max(0, ...ws.map((w) => countedDist(w) / 1000)), fmt: (v) => `${fmt1(v)} km` }; } },
];
/** Einföld slembitala sem er alltaf sú sama fyrir sömu viku (allir fá sömu áskoranir í hverri viku). */
function seeded(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function weekChallenges(monday) {
  const r = seeded(Math.round(monday.getTime() / 864e5) * 7919);
  const pool = CHALLENGES.slice(); // sama úrval óháð stillingum, svo eldri vikur breytist ekki
  const out = [];
  while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0].make(r));
  return out;
}
const weekOf = (date) => mondayOf(new Date(date)).getTime();
/** Allt stigayfirlitið: heildarstig, stig vikunnar og staða áskorana. */
function scoreState() {
  const streaks = streakByDay();
  let total = 0; const weeks = new Map();
  for (const w of state.walks) {
    const p = walkPoints(w, streaks).total; total += p;
    const k = weekOf(w.date); if (!weeks.has(k)) weeks.set(k, { pts: 0, walks: [] });
    // Áskoranir telja bara ferðir sem gefa stig (ekki „vistað án GPS")
    const wk = weeks.get(k); wk.pts += p; if (countedDist(w) > 0) wk.walks.push(w);
  }
  // Bónus fyrir kláraðar áskoranir, í öllum vikum sem gengið var
  for (const [k, wk] of weeks) {
    const done = weekChallenges(new Date(k)).filter((c) => c.value(wk.walks) >= c.target).length;
    wk.bonus = done * CHALLENGE_BONUS; total += wk.bonus;
  }
  const thisWeek = weekOf(new Date()), cur = weeks.get(thisWeek) || { pts: 0, walks: [], bonus: 0 };
  const challenges = weekChallenges(new Date(thisWeek)).map((c) => { const v = c.value(cur.walks); return { ...c, v, done: v >= c.target }; });
  return { total, week: cur.pts + (cur.bonus || 0), challenges, title: titleFor(total), streak: streaks.get(dayStart(new Date())) || 0 };
}
function renderScore() {
  const s = scoreState(), { cur, next } = s.title;
  $('s-title').textContent = `${cur[1]} ${cur[2]}`;
  $('s-points').textContent = fmtInt(s.total);
  $('s-next').textContent = next ? `${fmtInt(next[0] - s.total)} stig í ${next[1]} ${next[2]}` : 'Hæsti titill náður!';
  $('s-bar').style.width = next ? `${Math.round(100 * (s.total - cur[0]) / (next[0] - cur[0]))}%` : '100%';
  const mult = s.streak >= 7 ? ' · 🔥 ×1,5 stig (7+ dagar í röð)' : s.streak >= 3 ? ' · 🔥 ×1,2 stig (3+ dagar í röð)' : '';
  $('s-week').textContent = `${fmtInt(s.week)} stig í þessari viku${mult}`;
  const box = $('challenges'); box.textContent = '';
  for (const c of s.challenges) {
    const el = document.createElement('div'); el.className = 'challenge' + (c.done ? ' done' : '');
    el.innerHTML = '<span class="ch-i"></span><div class="ch-b"><div class="ch-t"></div><div class="bar"><i></i></div><small></small></div>';
    el.querySelector('.ch-i').textContent = c.done ? '✅' : c.icon;
    el.querySelector('.ch-t').textContent = c.label;
    el.querySelector('i').style.width = `${Math.min(100, Math.round(100 * c.v / c.target))}%`;
    el.querySelector('small').textContent = c.done ? `Klárað! +${CHALLENGE_BONUS} stig` : `${c.fmt(c.v)} af ${fmtInt(c.target)} · +${CHALLENGE_BONUS} stig`;
    box.appendChild(el);
  }
}

function renderChart() {
  const svg = $('chart'), weeks = 8, now = mondayOf(new Date()), data = [];
  for (let i = weeks - 1; i >= 0; i--) { const m = new Date(now); m.setDate(m.getDate() - 7 * i); data.push({ m, km: 0 }); }
  for (const w of state.walks) {
    const m = mondayOf(new Date(w.date)).getTime(), b = data.find((x) => x.m.getTime() === m);
    if (b) b.km += w.dist / 1000;
  }
  const max = Math.max(5, ...data.map((d) => d.km)), W = 320, H = 110, top = 16, base = 90, bw = W / weeks;
  svg.innerHTML = data.map((d, i) => {
    const h = (d.km / max) * (base - top), x = i * bw + 6;
    return `<rect class="bar${i === weeks - 1 ? ' now' : ''}" x="${x}" y="${base - h}" width="${bw - 12}" height="${Math.max(h, d.km ? 2 : 0)}" rx="3"></rect>` +
      (d.km ? `<text x="${x + (bw - 12) / 2}" y="${base - h - 4}" text-anchor="middle">${fmt1(d.km)}</text>` : '') +
      `<text x="${x + (bw - 12) / 2}" y="${H - 4}" text-anchor="middle">${d.m.getDate()}.${d.m.getMonth() + 1}</text>`;
  }).join('') + `<line x1="0" x2="${W}" y1="${base}" y2="${base}" stroke="currentColor" stroke-opacity=".2"></line>`;
}

function periodStart(p) {
  const now = new Date();
  if (p === 'week') return mondayOf(now);
  if (p === 'month') return new Date(now.getFullYear(), now.getMonth(), 1);
  if (p === 'year') return new Date(now.getFullYear(), 0, 1);
  return new Date(0);
}
const fmtInt = (n) => Math.round(n).toLocaleString('is-IS');
function renderDash() {
  renderSafety();
  const from = periodStart(state.period), ws = state.walks.filter((w) => new Date(w.date) >= from);
  const dist = ws.reduce((s, w) => s + w.dist, 0), mins = ws.reduce((s, w) => s + (w.seconds || 0), 0) / 60;
  $('d-count').textContent = fmtInt(ws.length);
  $('d-km').textContent = dist >= 100000 ? fmtInt(dist / 1000) : fmtKm(dist);
  $('d-min').textContent = fmtInt(mins);
  $('d-hours').textContent = mins >= 60 ? `≈ ${fmt1(mins / 60)} klst` : '';
  if (strideFor(5.5)) {
    const steps = ws.reduce((s, w) => s + walkSteps(w), 0);
    const days = new Set(ws.map((w) => dayKey(new Date(w.date)))).size;
    $('d-steps').textContent = fmtInt(steps);
    $('d-steps-note').textContent = days ? `≈ ${fmtInt(steps / days)} á göngudag` : '';
  } else { $('d-steps').textContent = '–'; $('d-steps-note').textContent = 'Settu inn hæð á Ný leið'; }
  $('d-avg').textContent = ws.length ? fmtKm(dist / ws.length) : '–';
  $('d-long').textContent = ws.length ? fmtKm(Math.max(...ws.map((w) => w.dist))) : '–';
  $('d-new').textContent = fmtKm(ws.reduce((s, w) => s + w.dist * (w.novelty || 0), 0));
  $('d-streak').textContent = streaks().current;
  renderScore();
  renderChart();
  const bs = badgeState(), box = $('badges'); box.textContent = '';
  for (const b of BADGES) {
    const el = document.createElement('div'); const ok = b.test(bs);
    el.className = 'badge' + (ok ? '' : ' locked'); el.title = ok ? 'Náð' : 'Ekki náð enn';
    el.innerHTML = `<span class="e">${b.icon}</span>`; el.append(b.name); box.appendChild(el);
  }
}
for (const b of document.querySelectorAll('#seg-period button')) {
  b.onclick = () => {
    state.period = b.dataset.p;
    for (const o of document.querySelectorAll('#seg-period button')) o.setAttribute('aria-pressed', String(o === b));
    renderDash();
  };
}

function renderLog() {
  const n = state.rejected.length, fr = $('btn-forget-rejected');
  fr.hidden = !n; fr.textContent = `Gleyma ${n} ${n === 1 ? 'hafnaðri leið' : 'höfnuðum leiðum'}`;
  const list = $('walk-list'); list.textContent = '';
  if (!state.walks.length) { list.innerHTML = '<p class="small">Engar ferðir ennþá. Búðu til leið og ýttu á „Byrja að ganga" eða „Ég gekk þessa leið", eða lestu inn GPX skrár hér fyrir neðan.</p>'; return; }
  const logStreaks = streakByDay();
  for (const w of state.walks) {
    const d = new Date(w.date), row = document.createElement('div'); row.className = 'walk';
    row.innerHTML = '<div class="info"><div class="t"></div><div class="m"></div></div><div class="act"><span class="pill"></span><button class="icon-btn" data-a="fav" title="Setja í uppáhald">☆</button><button class="icon-btn" data-a="gpx" title="Sækja sem GPX">GPX</button><button class="icon-btn" data-a="del" title="Eyða ferð">✕</button></div>';
    const kind = w.source === 'gpx' ? (w.name || 'Innflutt ferð') : w.mode === 'dest' ? 'Á áfangastað' : w.mode === 'free' ? '🚶 Frjáls ganga' : 'Hringur';
    row.querySelector('.t').textContent = d.toLocaleDateString('is-IS', { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + kind;
    const st = walkSteps(w);
    row.querySelector('.m').textContent = `${fmtKm(w.dist)} km · ${Math.round(w.seconds / 60)} mín${st ? ` · ${fmtSteps(st)} skref` : ''} · ${Math.round((w.novelty ?? 0) * 100)}% nýtt${toughWeather(w.wx) ? ' · 🌧️' : ''}${w.tracked ? ' · GPS' : ''}${w.noPts ? ' · án stiga' : ''}${w.source === 'gpx' ? ' · GPX' : ''}`;
    row.querySelector('.pill').textContent = `🏅 ${walkPoints(w, logStreaks).total} stig`;
    row.querySelector('.pill').title = `${Math.round((w.novelty ?? 0) * 100)}% nýjar slóðir`;
    // Áhugaverðir staðir sem gengið var framhjá: hægt að lesa aftur eftir ferðina
    if (w.sights?.length) {
      const det = document.createElement('details'); det.className = 'walk-sights';
      det.innerHTML = `<summary>📖 ${w.sights.length} ${w.sights.length === 1 ? 'áhugaverður staður' : 'áhugaverðir staðir'} á leiðinni</summary><div class="sights"></div>`;
      det.addEventListener('toggle', () => {
        const box = det.querySelector('.sights');
        if (det.open && !box.children.length) for (const s of w.sights) box.appendChild(sightCard(s));
      });
      queueMicrotask(() => row.after(det));
    }
    row.querySelector('.info').onclick = () => {
      layers.route.clearLayers(); L.polyline(w.coords, { color: css('--route'), weight: 6 }).addTo(layers.route);
      map.fitBounds(L.polyline(w.coords).getBounds(), { padding: [30, 30] });
    };
    const favBtn = row.querySelector('[data-a=fav]');
    if (w.favId && state.favs.some((f) => f.id === w.favId)) { favBtn.textContent = '★'; favBtn.title = 'Í uppáhaldi'; }
    favBtn.onclick = () => {
      if (w.favId && state.favs.some((f) => f.id === w.favId)) return showMsg('Þessi leið er þegar í uppáhaldi.');
      // Frjáls ganga verður að hring ef hún endaði nálægt upphafinu, annars leið á áfangastað
      const favMode = w.mode === 'free' ? (GEO.dist(w.coords[0], w.coords[w.coords.length - 1]) < 150 ? 'loop' : 'dest') : w.mode;
      const fav = addFav(w.coords, w.dist, favMode, w.name);
      w.favId = fav.id; saveWalks(); renderLog(); showMsg(`„${fav.name}" er komin í uppáhaldsleiðir á flipanum Ný leið.`);
    };
    row.querySelector('[data-a=gpx]').onclick = () => downloadText(toGpx(w.coords, `Spölur ${d.toLocaleDateString('is-IS')}`), `ferd-${w.date.slice(0, 10)}.gpx`, 'application/gpx+xml');
    const del = row.querySelector('[data-a=del]');
    del.onclick = () => {
      if (!del.classList.contains('danger')) { del.classList.add('danger'); del.textContent = 'Eyða?'; setTimeout(() => { del.classList.remove('danger'); del.textContent = '✕'; }, 3000); return; }
      state.walks = state.walks.filter((x) => x.id !== w.id); layers.route.clearLayers(); walksChanged();
    };
    list.appendChild(row);
  }
}

/* =========================================================
 * Hverfið
 * ========================================================= */
async function renderArea(load = true) {
  if (!AREA.streets.size && load) {
    const c = state.start || [map.getCenter().lat, map.getCenter().lng];
    showMsg('Sæki götur á svæðinu…', false, 'area-msg');
    try { await ensureArea(c, 1500); showMsg('', false, 'area-msg'); }
    catch (e) { showMsg(e.message, true, 'area-msg'); return; }
  }
  if (!AREA.streets.size) return;
  const cov = AREA.coverage(visited());
  $('a-pct').textContent = Math.round(cov.pct * 100) + '%';
  $('a-names').textContent = `${cov.namedDone}/${cov.namedTotal}`;
  $('a-km').textContent = `${fmtKm(cov.done)}/${fmtKm(cov.total)}`;
  drawTodo();

  const c = state.start || [map.getCenter().lat, map.getCenter().lng], near = new Map();
  for (const s of cov.unexplored) {
    if (!s.name) continue;
    let d = Infinity; for (const p of GEO.resample(s.coords, 50)) d = Math.min(d, GEO.dist(c, p));
    if (!near.has(s.name) || near.get(s.name) > d) near.set(s.name, d);
  }
  const list = $('near-list'); list.textContent = '';
  const top = [...near.entries()].sort((a, b) => a[1] - b[1]).slice(0, 8);
  if (!top.length) list.innerHTML = '<p class="small">Þú hefur gengið allar nafngreindar götur á svæðinu. Sæktu stærra svæði.</p>';
  for (const [name, d] of top) {
    const row = document.createElement('div'), a = document.createElement('b'), b = document.createElement('span');
    a.textContent = name; a.style.fontWeight = '500'; b.textContent = d < 1000 ? `${Math.round(d / 10) * 10} m` : `${fmtKm(d)} km`;
    row.append(a, b); list.appendChild(row);
  }
}
$('btn-load-area').onclick = async () => {
  const b = map.getBounds(), box = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
  if (box[2] - box[0] > 0.08) return showMsg('Svæðið er of stórt. Þysjaðu nær og reyndu aftur.', true, 'area-msg');
  $('btn-load-area').disabled = true; showMsg('Sæki götur…', false, 'area-msg');
  try { await AREA.load(box); showMsg('', false, 'area-msg'); renderArea(false); }
  catch (e) { showMsg(e.message, true, 'area-msg'); }
  finally { $('btn-load-area').disabled = false; }
};
$('btn-explore').onclick = () => {
  $('chk-explore').checked = true; $('chk-new').checked = true; setTab('plan');
  if (!state.start) return showMsg('Veldu upphafsstað fyrst, t.d. með 📍 Hér.', true);
  if (stepsNeedHeight()) { $('in-height').focus(); return showMsg('Settu inn hæð þína (cm) svo appið geti reiknað út hve langt skrefin ná.', true); }
  if (state.mode === 'loop' && !targetMeters()) { $('in-km').focus(); return showMsg('Segðu hvað þú vilt fara langt, hversu lengi eða hve mörg skref.', true); }
  generate();
};
$('chk-todo').onchange = drawTodo;

/* =========================================================
 * GPX innflutningur og öryggisafrit
 * ========================================================= */
$('in-gpx').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  let added = 0, skipped = 0, noTime = 0;
  for (const f of files) {
    try {
      const doc = new DOMParser().parseFromString(await f.text(), 'application/xml');
      const pts = [...doc.getElementsByTagName('trkpt'), ...doc.getElementsByTagName('rtept')];
      const all = pts.map((p) => ({ c: [parseFloat(p.getAttribute('lat')), parseFloat(p.getAttribute('lon'))], t: Date.parse(p.getElementsByTagName('time')[0]?.textContent || '') }))
        .filter((x) => isFinite(x.c[0]) && isFinite(x.c[1]));
      const coords = all.map((x) => x.c);
      if (coords.length < 2) { skipped++; continue; }
      const times = all.map((x) => x.t).filter(isFinite).map((t) => new Date(t).toISOString());
      const dist = GEO.length(coords);
      // Stig bara ef hver punktur hefur tíma; þá eru kaflar á bíla-hraða ekki taldir með.
      // Leið teiknuð í tölvu (engir tímar) gefur engin stig.
      const timed = all.every((x) => isFinite(x.t));
      const guard = timed ? { ptsDist: Math.round(walkingDist(coords, all.map((x) => x.t))) } : { noPts: true };
      const date = times[0] ? new Date(times[0]).toISOString() : new Date(f.lastModified || Date.now()).toISOString();
      const seconds = times.length > 1 ? Math.round((new Date(times[times.length - 1]) - new Date(times[0])) / 1000) : Math.round(dist / 1000 / 5 * 3600);
      if (state.walks.some((w) => w.date === date && Math.abs(w.dist - dist) < 50)) { skipped++; continue; }
      const name = doc.getElementsByTagName('name')[0]?.textContent?.trim() || f.name.replace(/\.gpx$/i, '');
      const walk = makeWalk({ coords, dist, seconds, date, tracked: !!times.length, ...guard, source: 'gpx', name, mode: GEO.dist(coords[0], coords[coords.length - 1]) < 200 ? 'loop' : 'dest' });
      state.walks.push(walk); visitedCache = null; added++; if (walk.noPts) noTime++;
    } catch { skipped++; }
  }
  state.walks.sort((a, b) => b.date.localeCompare(a.date));
  walksChanged();
  showMsg(`Las inn ${added} ${added === 1 ? 'ferð' : 'ferðir'}.${skipped ? ` ${skipped} sleppt (tvítekið eða engin leið í skránni).` : ''}${noTime ? ` Engin stig fyrir ${noTime === 1 ? 'eina ferð' : noTime + ' ferðir'}, því tíma vantar í skrána.` : ''}`, !added);
  setTab('log');
};
$('chk-all').onchange = drawHistory;
/* Öryggisafrit: allar stillingar og gögn appsins (göngur, uppáhaldsleiðir, hafnaðar leiðir, hæð o.fl.) í einni skrá. */
const BACKUP_AT = 'hverfishringur.backupAt';
const BACKUP_SKIP = new Set([TRACK_KEY, BACKUP_AT, 'hverfishringur.areas.v1']); // götukortin eru sótt aftur af netinu
function lastBackup() { try { return parseInt(localStorage.getItem(BACKUP_AT), 10) || 0; } catch { return 0; } }
function backupAgo() {
  const t = lastBackup(); if (!t) return 'Þú hefur aldrei vistað afrit.';
  const days = Math.floor((Date.now() - t) / 864e5);
  return `Síðasta afrit: ${days === 0 ? 'í dag' : days === 1 ? 'í gær' : `fyrir ${days} dögum`}.`;
}
async function saveBackup() {
  const data = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('hverfishringur.') && !BACKUP_SKIP.has(k)) data[k] = localStorage.getItem(k); }
  const day = new Date().toISOString().slice(0, 10), name = `spolur-afrit-${day}.json`;
  const blob = new Blob([JSON.stringify({ app: 'spolur', v: 1, saved: new Date().toISOString(), walks: state.walks.length, data })], { type: 'application/json' });
  try {
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: 'Spölur – öryggisafrit' });
    else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
    try { localStorage.setItem(BACKUP_AT, String(Date.now())); } catch {}
    showMsg(`Öryggisafrit vistað (${state.walks.length} ${state.walks.length === 1 ? 'ganga' : 'göngur'}). Geymdu skrána á öruggum stað, t.d. í iCloud Drive, Google Drive eða tölvupósti.`);
  } catch (e) { if (e?.name !== 'AbortError') showMsg('Tókst ekki að vista afritið.', true); }
  renderSafety();
}
/** Les inn afrit og bætir við það sem er í símanum (ekkert sem fyrir er hverfur). */
function loadBackup(text) {
  let j; try { j = JSON.parse(text); } catch { throw new Error('Þetta er ekki gilt afrit.'); }
  // Eldri afrit voru bara listi af göngum
  const data = Array.isArray(j) ? { [STORE]: JSON.stringify(j) } : j?.data;
  if (!data || typeof data !== 'object') throw new Error('Þetta er ekki gilt afrit.');
  const list = (v) => { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; } };
  const before = state.walks.length;
  // Göngur og uppáhaldsleiðir: bæta við eftir auðkenni. Hafnaðar leiðir: sameina.
  const ids = new Set(state.walks.map((w) => w.id));
  const walks = list(data[STORE]).filter((w) => w && Array.isArray(w.coords) && w.date && !ids.has(w.id));
  state.walks = [...state.walks, ...walks].sort((a, b) => b.date.localeCompare(a.date));
  const favIds = new Set(state.favs.map((f) => f.id));
  state.favs = [...state.favs, ...list(data['hverfishringur.favs.v1']).filter((f) => f && f.id && !favIds.has(f.id))]; saveFavs();
  state.rejected = [...new Set([...state.rejected, ...list(data['hverfishringur.rejected.v1'])])]; saveRejected();
  // Stillingar (hæð, bjalla o.fl.): aðeins ef þær vantar í símann
  for (const [k, v] of Object.entries(data)) {
    if (!k.startsWith('hverfishringur.') || BACKUP_SKIP.has(k) || typeof v !== 'string' || [STORE, 'hverfishringur.favs.v1', 'hverfishringur.rejected.v1'].includes(k)) continue;
    try { if (localStorage.getItem(k) === null) localStorage.setItem(k, v); } catch {}
  }
  walksChanged();
  return state.walks.length - before;
}
$('btn-export').onclick = saveBackup;
$('in-backup').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const n = loadBackup(await f.text());
    showMsg(n ? `Afrit lesið inn: ${n} ${n === 1 ? 'ganga bættist' : 'göngur bættust'} við.` : 'Afrit lesið inn. Allar göngurnar í því voru þegar í símanum.');
  } catch (err) { showMsg(err.message, true); }
  setTab('log');
};

/** Áminningar á Yfirliti: setja appið á heimaskjá og vista afrit. */
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function renderSafety() {
  const box = $('safety'); box.textContent = '';
  $('backup-when').textContent = backupAgo();
  const n = state.walks.length; if (!n) { box.hidden = true; return; }
  const card = (html) => { const d = document.createElement('div'); d.innerHTML = html; box.appendChild(d); return d; };
  if (!isInstalled()) {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    card(`<p><b>📲 Settu Spölur á heimaskjáinn.</b> Annars getur síminn eytt göngunum þínum ef appið er ekki opnað í nokkra daga.</p>` +
      `<p class="small" style="margin:0">${ios ? 'Í Safari: ýttu á Deila-hnappinn (ferningur með ör upp) og veldu „Bæta á heimaskjá".' : 'Í Chrome: ýttu á ⋮ efst til hægri og veldu „Setja upp app" eða „Bæta á heimaskjá".'}</p>`);
  }
  const t = lastBackup();
  if (n >= 3 && (!t || Date.now() - t > 30 * 864e5)) {
    const d = card(`<p><b>💾 Vistaðu öryggisafrit.</b> Göngurnar þínar (${n}) eru bara geymdar í þessum síma. ${backupAgo()}</p><button class="btn sec sm">Vista afrit núna</button>`);
    d.querySelector('button').onclick = saveBackup;
  }
  box.hidden = !box.children.length;
}

/* =========================================================
 * Inntak, flipar og ræsing
 * ========================================================= */
map.on('click', (e) => {
  if (state.track) return;
  const p = [e.latlng.lat, e.latlng.lng];
  if (state.mode === 'dest' && state.start && !state.dest) setDest(p, 'Valinn staður á korti');
  else setStart(p, 'Valinn staður á korti');
});
// „📍 Hér": sýnir framvindu á hnappnum sjálfum og skilaboð beint undir honum (ekki neðst á síðunni)
$('btn-gps').onclick = () => {
  const btn = $('btn-gps'), say = (t, err) => showMsg(t, err, 'gps-msg');
  if (!navigator.geolocation) return say('Þessi vafri styður ekki staðsetningu. Skrifaðu heimilisfang eða smelltu á kortið.', true);
  if (!window.isSecureContext) return say('Staðsetning virkar bara á öruggri slóð (https). Opnaðu appið af réttri slóð.', true);
  btn.disabled = true; btn.textContent = '⏳ Leita…'; say('Sæki staðsetningu… Ef síminn spyr, veldu „Leyfa".');
  const done = () => { btn.disabled = false; btn.textContent = '📍 Hér'; };
  navigator.geolocation.getCurrentPosition((pos) => {
    done();
    const p = [pos.coords.latitude, pos.coords.longitude];
    setStart(p, 'Staðsetningin mín'); $('start-input').dataset.done = 'Staðsetningin mín'; map.setView(p, 15);
    say(`📍 Fann þig (nákvæmni um ${Math.round(pos.coords.accuracy)} m).`);
    setTimeout(() => { if ($('gps-msg').textContent.startsWith('📍')) say(''); }, 4000);
  }, (err) => {
    done();
    const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent), chromeIOS = /CriOS/.test(navigator.userAgent);
    if (err.code === 1) {
      say(iPhone
        ? `Síminn leyfir ekki staðsetningu. Farðu í Stillingar → Persónuvernd og öryggi → Staðsetningarþjónusta → ${chromeIOS ? 'Chrome' : 'Safari-vefsíður'} og veldu „Við notkun". Endurhlaðaðu svo síðuna og ýttu aftur á „Hér".`
        : 'Vafrinn leyfir ekki staðsetningu. Ýttu á lásinn eða ⓘ við vefslóðina, leyfðu staðsetningu og reyndu aftur.', true);
    } else if (err.code === 3) {
      say('Það tók of langan tíma að finna staðsetningu. Prófaðu aftur úti eða nær glugga, eða smelltu á kortið.', true);
    } else {
      say('Síminn fann ekki staðsetningu núna. Athugaðu að kveikt sé á staðsetningu og reyndu aftur, eða smelltu á kortið.', true);
    }
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
};
const AUTO = /^(Staðsetningin mín|Valinn staður á korti|Sameiginleg leið|Uppáhaldsleið)$/;

/* ---------- Heimilisfangaleit með valglugga ----------
 * Ef fleiri en eitt heimilisfang passar (t.d. sama gata í Reykjavík og á Blönduósi)
 * birtist listi undir reitnum, næstu staðirnir efst, og notandinn velur. */
const pending = new Map(); // reitur -> { q, promise, close }
function pickPlace(id, q) {
  const cur = pending.get(id);
  if (cur && cur.q === q) return cur.promise; // sama leit í gangi (t.d. bæði „change" og „Búa til leið")
  cur?.close(null);
  let close = null, cancelled = false;
  const promise = (async () => {
    const near = state.start || [map.getCenter().lat, map.getCenter().lng];
    const list = await geocodeMany(q, near);
    if (cancelled) return null; // notandinn breytti reitnum meðan leitað var
    if (!list.length) throw new Error(`Fann ekki „${q}". Prófaðu að bæta við bæjarnafni.`);
    if (list.length === 1) return list[0];
    return await new Promise((resolve) => { close = resolve; showChoices(id, list, resolve); });
  })().finally(() => { if (pending.get(id)?.promise === promise) pending.delete(id); hideChoices(id); });
  pending.set(id, { q, promise, close: (v) => { cancelled = true; close?.(v); } });
  return promise;
}
function hideChoices(id) { const box = $(id + '-choices'); if (box) { box.hidden = true; box.textContent = ''; } }
function showChoices(id, list, resolve) {
  const box = $(id + '-choices'); box.textContent = '';
  const head = document.createElement('div'); head.className = 'choices-head';
  head.textContent = `${list.length} staðir passa. Hvern áttu við?`;
  box.appendChild(head);
  for (const c of list.slice(0, 8)) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'choice';
    b.innerHTML = '<b></b><span></span>';
    b.querySelector('b').textContent = c.title;
    b.querySelector('span').textContent = c.sub + (c.d ? ` · ${c.d < 1000 ? Math.round(c.d / 10) * 10 + ' m' : fmtKm(c.d) + ' km'} frá kortinu` : '');
    b.onclick = () => resolve(c);
    box.appendChild(b);
  }
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'icon-btn'; cancel.textContent = 'Hætta við';
  cancel.onclick = () => resolve(null);
  box.appendChild(cancel);
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
/** Finnur heimilisfangið í reitnum og setur það sem upphafsstað eða endastöð. Skilar false ef hætt var við. */
async function geocodeField(id, which) {
  const v = $(id).value.trim();
  if (!v || AUTO.test(v) || $(id).dataset.done === v) return true;
  const hit = await pickPlace(id, v);
  if (!hit) return false;
  map.setView(hit.p, 15);
  which === 'start' ? setStart(hit.p, hit.label) : setDest(hit.p, hit.label);
  $(id).dataset.done = hit.label; // fullt heimilisfang með bæjarnafni, svo það sjáist hvað var valið
  return true;
}
/** Stopp á eigin heimilisfangi: sama valgluggi; valinn staður geymdur svo leiðasmíðin noti hann. */
async function pickStop() {
  const v = $('stop-input').value.trim();
  if (!v || stopCache.has(v)) return true;
  const hit = await pickPlace('stop-input', v);
  if (!hit) return false;
  stopCache.set(hit.label, hit.p); $('stop-input').value = hit.label;
  return true;
}
for (const [id, which] of [['start-input', 'start'], ['dest-input', 'dest']]) {
  $(id).addEventListener('change', () => geocodeField(id, which).then(() => showMsg('')).catch((e) => showMsg(e.message, true)));
  $(id).addEventListener('input', () => pending.get(id)?.close(null)); // ný leit: loka gömlum lista
}
$('stop-input').addEventListener('change', () => pickStop().catch((e) => showMsg(e.message, true)));
$('stop-input').addEventListener('input', () => pending.get('stop-input')?.close(null));
for (const b of document.querySelectorAll('#seg-mode button')) {
  b.onclick = () => {
    state.mode = b.dataset.mode;
    for (const o of document.querySelectorAll('#seg-mode button')) o.setAttribute('aria-pressed', String(o === b));
    $('dest-wrap').hidden = state.mode !== 'dest';
    forgetShown(); resetRoute(); drawPins();
  };
}
for (const id of Object.keys(GOAL_FIELDS)) $(id).addEventListener('input', () => { state.goalSrc = id; });
for (const id of ['in-km', 'in-min', 'in-steps', 'in-height', 'in-pace', 'in-pref', 'in-stop', 'stop-input']) $(id).addEventListener('input', () => { updateHint(); forgetShown(); });
// Sýnir hraðann undir valinu (textinn í reitnum styttist á litlum skjám)
const fmtKmh = (kmh) => String(kmh).replace('.', ',');
function fmtPerKm(kmh) { const s = Math.round(3600 / kmh); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function showPaceInfo() {
  const sel = $('in-pace'), kmh = parseFloat(sel.value), mine = sel.selectedOptions[0]?.id === 'pace-mine';
  $('pace-info').textContent = `${mine ? `Meðaltal síðustu ${state.myPace.n} gangna: ` : ''}${fmtKmh(kmh)} km/klst · ${fmtPerKm(kmh)} mín/km`;
}
/* ---------- Minn hraði ----------
 * Meðalgönguhraðinn þinn (miðgildi) úr síðustu 10 GPS-skráðu göngunum.
 * Hlaup (yfir 7,5 km/klst), mjög stuttar ferðir og ferðir með stoppi (kaffihús o.fl.) eru ekki taldar með. */
function myPace() {
  const v = state.walks.filter((w) => w.tracked && !w.stop && w.seconds >= 300 && w.dist >= 800)
    .map((w) => (w.dist / 1000) / (w.seconds / 3600)).filter((k) => k >= 3 && k <= 7.5).slice(0, 10).sort((a, b) => a - b);
  if (v.length < 2) return null;
  const mid = v.length / 2, med = v.length % 2 ? v[Math.floor(mid)] : (v[mid - 1] + v[mid]) / 2;
  return { kmh: Math.round(med * 10) / 10, n: v.length };
}

function updateMyPace() {
  const sel = $('in-pace'), mp = myPace(); let opt = $('pace-mine');
  state.myPace = mp;
  if (!mp) {
    if (opt) { const was = opt.selected; opt.remove(); if (was) sel.value = '5.5'; }
  } else {
    const fresh = !opt;
    if (fresh) { opt = document.createElement('option'); opt.id = 'pace-mine'; sel.prepend(opt); }
    opt.value = String(mp.kmh); opt.textContent = `Minn hraði · ${fmtKmh(mp.kmh)} km/klst`;
    if (fresh && !state.paceTouched) opt.selected = true; // sjálfgefið val, nema notandinn hafi valið annað
  }
  showPaceInfo(); updateHint();
}
for (const ev of ['change', 'input']) $('in-pace').addEventListener(ev, () => { state.paceTouched = true; showPaceInfo(); });
updateMyPace();
$('in-stop').addEventListener('change', () => { $('stop-input').hidden = $('in-stop').value !== 'addr'; if (!$('stop-input').hidden) $('stop-input').focus(); });
// Hæðin er munuð á milli skipta (aðeins á þessu tæki)
try { const h = localStorage.getItem('hverfishringur.height'); if (h) $('in-height').value = h; } catch {}
$('in-height').addEventListener('change', () => { try { const h = num('in-height'); if (h >= 100 && h <= 230) localStorage.setItem('hverfishringur.height', String(Math.round(h))); } catch {} renderDash(); renderLog(); });
// ⓘ við hæðina: útskýrir af hverju beðið er um hana
$('btn-height-info').onclick = () => {
  const box = $('height-info'), open = box.hidden;
  box.hidden = !open; $('btn-height-info').setAttribute('aria-expanded', String(open));
};
// Bjöllustillingin er munuð á milli skipta
try { $('chk-bell').checked = localStorage.getItem('hverfishringur.bell') !== '0'; } catch {}
$('chk-bell').addEventListener('change', () => { try { localStorage.setItem('hverfishringur.bell', $('chk-bell').checked ? '1' : '0'); } catch {} if ($('chk-bell').checked) bell(); });
// Barnavagnsstillingin er munuð á milli skipta
try { $('chk-stroller').checked = localStorage.getItem('hverfishringur.stroller') === '1'; } catch {}
$('chk-stroller').addEventListener('change', () => { try { localStorage.setItem('hverfishringur.stroller', $('chk-stroller').checked ? '1' : '0'); } catch {} forgetShown(); });
$('btn-gen').onclick = async () => {
  try {
    const waiting = ['start-input', 'dest-input', 'stop-input'].some((id) => pending.has(id));
    if (waiting) showMsg('Veldu rétt heimilisfang í listanum hér fyrir ofan.');
    if (!await geocodeField('start-input', 'start')) return showMsg('');
    if (state.mode === 'dest' && !await geocodeField('dest-input', 'dest')) return showMsg('');
    if ($('in-stop').value === 'addr' && !await pickStop()) return showMsg('');
  } catch (e) { return showMsg(e.message, true); }
  generate();
};
$('btn-again').onclick = generate;

function setTab(t) {
  state.tab = t;
  for (const k of TABS) { $('tab-' + k).setAttribute('aria-selected', String(k === t)); $('view-' + k).hidden = k !== t; }
  if (t === 'log') renderLog();
  if (t === 'dash') renderDash();
  if (t === 'area') renderArea(); else drawTodo();
}
const TABS = ['plan', 'dash', 'area', 'log'];
for (const k of TABS) $('tab-' + k).onclick = () => setTab(k);

/** Opnar leið sem var deilt með hlekk (#leid=...). */
function openSharedRoute() {
  const m = location.hash.match(/^#leid=(.+)$/); if (!m) return false;
  try {
    const coords = GEO.decode(decodeURIComponent(m[1]));
    if (coords.length < 2) return false;
    showSavedRoute(coords, `Þú opnaðir leið sem var deilt með þér: ${fmtKm(GEO.length(coords))} km. Ýttu á „Byrja að ganga" til að fá leiðsögn.`);
    return true;
  } catch { return false; }
}

updateHint(); drawHistory(); renderLog(); renderDash(); renderFavs();
if (!openSharedRoute() && state.walks.length) map.fitBounds(L.polyline(state.walks.map((w) => w.coords)).getBounds(), { padding: [30, 30] });
// Biðja vafrann að eyða ekki gögnum appsins sjálfkrafa (virkar í Chrome/Android; iPhone hunsar þetta nema appið sé á heimaskjá)
if (state.walks.length) navigator.storage?.persist?.().catch(() => {});
// Ganga sem var í gangi þegar appið lokaðist?
setTimeout(checkTrackDraft, 300);
// Uppfærslur: athuga með nýja útgáfu við opnun og þegar appið kemur aftur á skjáinn, og endurhlaða þá einu sinni.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadSW = !!navigator.serviceWorker.controller;
  let reloaded = false;
  // Aldrei endurhlaða í miðri göngu: þá tæki nýja útgáfan við næst þegar appið er opnað
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW && !reloaded && !state.track) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
}
