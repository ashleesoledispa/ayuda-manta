export const ITEMS = ['Comida', 'Agua', 'Colchones', 'Ropa', 'Limpieza', 'Medicinas'];
export const FRESH_MS = 3 * 60 * 60 * 1000; // después de 3 h, "llegó" pasa a "hace rato"
export const CELL = 0.0012; // ~130 m: el tamaño de cada cuadro del mapa
export const MANTA = { center: [-0.9677, -80.7089], zoom: 13 };
export const VIEWBOX = '-80.80,-0.90,-80.62,-1.03'; // para buscar solo dentro de Manta

export const cellOf = (lat, lng) => [Math.floor(lat / CELL), Math.floor(lng / CELL)];
export const cellKey = (i, j) => `${i}:${j}`;
export const cellBounds = (i, j) => [[i * CELL, j * CELL], [(i + 1) * CELL, (j + 1) * CELL]];

export function buildCells(reports) {
  const map = new Map();
  for (const r of [...reports].sort((a, b) => b.ts - a.ts)) {
    const [i, j] = cellOf(r.lat, r.lng);
    const key = cellKey(i, j);
    let c = map.get(key);
    if (!c) {
      c = { key, i, j, reports: [], state: {}, place: '' };
      map.set(key, c);
    }
    c.reports.push(r);
    if (!c.place && (r.place || r.ref)) c.place = r.place || r.ref;
    for (const it of r.need) if (!c.state[it]) c.state[it] = { k: 'need', ts: r.ts };
    for (const it of r.got) if (!c.state[it]) c.state[it] = { k: 'got', ts: r.ts };
  }
  for (const c of map.values()) {
    c.needs = ITEMS.filter((it) => c.state[it]?.k === 'need');
    c.gots = ITEMS.filter((it) => c.state[it]?.k === 'got');
    c.lastTs = c.reports[0].ts;
    c.lastGotTs = c.gots.reduce((m, it) => Math.max(m, c.state[it].ts), 0);
  }
  return map;
}

// Color de un cuadro según la vista:
//  "all"  = vista general (rojo falta, verde llegó, amarillo llegó hace rato)
//  "need" = solo dónde falta
//  "ok"   = solo dónde ya llegó (verde reciente, amarillo hace rato)
export function kindFor(c, mode, item, now) {
  const fresh = (ts) => (now - ts < FRESH_MS ? 'ok' : 'old');
  const s = item === 'all' ? null : c.state[item];
  const needs = item === 'all' ? c.needs.length > 0 : s?.k === 'need';
  const got = item === 'all' ? c.gots.length > 0 : s?.k === 'got';
  const gotTs = item === 'all' ? c.lastGotTs : s?.ts;
  if (mode === 'need') return needs ? 'need' : 'none';
  if (mode === 'ok') return got ? fresh(gotTs) : 'none';
  if (needs) return 'need';
  return got ? fresh(gotTs) : 'none';
}

export const timeFmt = (ts) =>
  new Date(ts).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false });

export function agoFmt(ts, now) {
  const m = Math.max(0, Math.round((now - ts) / 60000));
  if (m < 1) return 'ahora mismo';
  if (m < 60) return `hace ${m} min`;
  if (m < 1440) return `hace ${Math.floor(m / 60)} h`;
  return `hace ${Math.floor(m / 1440)} d`;
}

export const WINDOW_MS = 24 * 60 * 60 * 1000; // los avisos duran 24 horas
export const startOfDay = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const isToday = (ts) => new Date(ts).toDateString() === new Date().toDateString();

const NOM = 'https://nominatim.openstreetmap.org';

export async function searchPlaces(q) {
  const url = `${NOM}/search?format=jsonv2&limit=6&countrycodes=ec&accept-language=es&viewbox=${VIEWBOX}&bounded=1&addressdetails=1&q=${encodeURIComponent(q + ', Manta')}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('search');
  const rows = await res.json();
  return rows.map((r) => ({
    id: r.place_id,
    name: r.name || r.display_name.split(',')[0],
    detail: r.display_name.split(',').slice(1, 4).join(',').trim(),
    lat: parseFloat(r.lat),
    lng: parseFloat(r.lon)
  }));
}

export async function reversePlace(lat, lng) {
  try {
    const res = await fetch(`${NOM}/reverse?format=jsonv2&zoom=17&accept-language=es&lat=${lat}&lon=${lng}`);
    if (!res.ok) return '';
    const a = (await res.json()).address || {};
    const area = a.neighbourhood || a.suburb || a.quarter || a.city_district || '';
    return [a.road, area].filter(Boolean).join(', ').slice(0, 150);
  } catch {
    return '';
  }
}

const BBOX = '-80.80,-1.03,-80.62,-0.90'; // minLon,minLat,maxLon,maxLat (Manta)

// Sugerencias mientras se escribe (Photon, hecho para autocompletar sobre datos de OpenStreetMap)
export async function suggestPlaces(q, signal) {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=7&lat=-0.9677&lon=-80.7089&bbox=${BBOX}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error('suggest');
  const data = await res.json();
  const seen = new Set();
  const out = [];
  for (const f of data.features || []) {
    const p = f.properties || {};
    const name = p.name || [p.street, p.housenumber].filter(Boolean).join(' ');
    if (!name) continue;
    const detail = [p.name && p.street && p.street !== p.name ? p.street : '', p.district || p.locality || '', p.city || ''].filter(Boolean).join(', ');
    const key = name + '|' + detail;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: key + out.length, name, detail, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] });
  }
  return out;
}
