/* Landfræðileg hjálparföll: fjarlægðir, stefnur, reitir, einföldun og kóðun leiða. */
'use strict';

const GEO = (() => {
  const R = 6371000;
  const CELL_LAT = 0.0004, CELL_LNG = 0.0009; // ~45 m reitir á Íslandi
  const rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;

  function dist(a, b) {
    const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function dest(p, bearingDeg, d) {
    const br = rad(bearingDeg), ad = d / R, la = rad(p[0]), lo = rad(p[1]);
    const la2 = Math.asin(Math.sin(la) * Math.cos(ad) + Math.cos(la) * Math.sin(ad) * Math.cos(br));
    const lo2 = lo + Math.atan2(Math.sin(br) * Math.sin(ad) * Math.cos(la), Math.cos(ad) - Math.sin(la) * Math.sin(la2));
    return [deg(la2), deg(lo2)];
  }
  function bearing(a, b) {
    const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }
  const angleDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
  function length(c) { let s = 0; for (let i = 1; i < c.length; i++) s += dist(c[i - 1], c[i]); return s; }

  /** Jafndreifðir punktar á `step` metra fresti eftir línu. */
  function resample(c, step) {
    if (!c.length) return [];
    const out = [c[0]]; let carry = 0;
    for (let i = 1; i < c.length; i++) {
      const a = c[i - 1], b = c[i], seg = dist(a, b);
      if (!seg) continue;
      let t = step - carry;
      while (t <= seg) { const f = t / seg; out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); t += step; }
      carry = (carry + seg) % step;
    }
    return out;
  }
  /** Punkturinn sem er hlutfallið `f` (0–1) af leiðinni. */
  function along(c, f) {
    const target = length(c) * f; let acc = 0;
    for (let i = 1; i < c.length; i++) { acc += dist(c[i - 1], c[i]); if (acc >= target) return c[i]; }
    return c[c.length - 1];
  }

  const cellKey = (p) => Math.round(p[0] / CELL_LAT) + ':' + Math.round(p[1] / CELL_LNG);
  const cellCenter = (k) => { const [a, b] = k.split(':').map(Number); return [a * CELL_LAT, b * CELL_LNG]; };
  /** Reitir línu, með `ring` reitum til hliðar. */
  function cellsOf(c, ring = 0, step = 20) {
    const set = new Set();
    for (const p of resample(c, step)) {
      if (!ring) { set.add(cellKey(p)); continue; }
      const a = Math.round(p[0] / CELL_LAT), b = Math.round(p[1] / CELL_LNG);
      for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) set.add((a + i) + ':' + (b + j));
    }
    return set;
  }

  function pointInPolygon(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [yi, xi] = poly[i], [yj, xj] = poly[j];
      if ((yi > p[0]) !== (yj > p[0]) && p[1] < (xj - xi) * (p[0] - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function bboxOf(c) {
    let s = 90, w = 180, n = -90, e = -180;
    for (const [la, lo] of c) { if (la < s) s = la; if (la > n) n = la; if (lo < w) w = lo; if (lo > e) e = lo; }
    return [s, w, n, e];
  }

  /** Douglas-Peucker einföldun með vikmörkum í metrum. */
  function simplify(c, tol) {
    if (c.length < 3) return c.slice();
    const k = Math.cos(rad(c[0][0])) * 111320, xy = c.map(([la, lo]) => [lo * k, la * 110540]);
    const keep = new Uint8Array(c.length); keep[0] = keep[c.length - 1] = 1;
    const stack = [[0, c.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop(); let maxD = 0, idx = -1;
      const [x1, y1] = xy[s], [x2, y2] = xy[e], dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
      for (let i = s + 1; i < e; i++) {
        const [x, y] = xy[i];
        let t = L ? ((x - x1) * dx + (y - y1) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > tol) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
    }
    return c.filter((_, i) => keep[i]);
  }

  /** Google „encoded polyline" (nákvæmni 5 aukastafir). */
  function encode(c) {
    let out = '', pla = 0, plo = 0;
    const enc = (v) => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
    for (const [la, lo] of c) { const a = Math.round(la * 1e5), b = Math.round(lo * 1e5); enc(a - pla); enc(b - plo); pla = a; plo = b; }
    return out;
  }
  function decode(s) {
    const out = []; let i = 0, la = 0, lo = 0;
    const dec = () => { let r = 0, sh = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); return r & 1 ? ~(r >> 1) : r >> 1; };
    while (i < s.length) { la += dec(); lo += dec(); out.push([la / 1e5, lo / 1e5]); }
    return out;
  }

  return { dist, dest, bearing, angleDiff, length, resample, along, cellKey, cellCenter, cellsOf, pointInPolygon, bboxOf, simplify, encode, decode };
})();
