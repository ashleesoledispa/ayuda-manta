import { createClient } from '@supabase/supabase-js';
import { ITEMS, WINDOW_MS } from './lib.js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const isLive = Boolean(url && key);
const sb = isLive ? createClient(url, key) : null;

const norm = (r) => ({
  id: r.id,
  ts: Date.parse(r.created_at),
  lat: r.lat,
  lng: r.lng,
  got: r.got || [],
  need: r.need || [],
  note: r.note || '',
  ref: r.ref || '',
  place: r.place || ''
});

// ---------- Modo demostración (sin Supabase): guarda en este navegador ----------
const DEMO_KEY = 'ayuda-manta-demo-v1';
function demoLoad() {
  try {
    const saved = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
    if (saved) return saved;
  } catch {}
  const now = Date.now();
  const m = (min) => new Date(now - min * 60000).toISOString();
  const seed = [
    { id: 'd1', created_at: m(25), lat: -0.9593, lng: -80.7118, got: ['Comida'], need: ['Colchones'], note: 'Entregué 60 almuerzos, pero faltan colchones', ref: '', place: 'Dato de ejemplo' },
    { id: 'd2', created_at: m(40), lat: -0.9712, lng: -80.7032, got: [], need: ['Agua', 'Comida'], note: 'Nadie ha llegado a esta calle', ref: '', place: 'Dato de ejemplo' },
    { id: 'd3', created_at: m(300), lat: -0.9655, lng: -80.7185, got: ['Agua'], need: [], note: '', ref: '', place: 'Dato de ejemplo' },
    { id: 'd4', created_at: m(95), lat: -0.9768, lng: -80.7105, got: [], need: ['Medicinas'], note: '', ref: '', place: 'Dato de ejemplo' }
  ];
  localStorage.setItem(DEMO_KEY, JSON.stringify(seed));
  return seed;
}

export async function loadReports() {
  if (!isLive) return demoLoad().map(norm).filter((r) => r.ts >= Date.now() - WINDOW_MS).sort((a, b) => b.ts - a.ts);
  // Los avisos duran 24 horas: solo se piden los de las últimas 24 h
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { data, error } = await sb
    .from('reports')
    .select('id,created_at,lat,lng,got,need,note,ref,place')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(3000);
  if (error) throw error;
  return data.map(norm);
}

export async function addReport(r) {
  const payload = {
    lat: +r.lat.toFixed(6),
    lng: +r.lng.toFixed(6),
    got: r.got.filter((x) => ITEMS.includes(x)),
    need: r.need.filter((x) => ITEMS.includes(x)),
    note: r.note.trim().slice(0, 280) || null,
    ref: r.ref.trim().slice(0, 120) || null,
    place: (r.place || '').slice(0, 160) || null
  };
  if (!isLive) {
    const all = demoLoad();
    const row = { id: 'd' + Date.now(), created_at: new Date().toISOString(), ...payload };
    localStorage.setItem(DEMO_KEY, JSON.stringify([row, ...all]));
    return norm(row);
  }
  const { data, error } = await sb.from('reports').insert(payload).select().single();
  if (error) throw error;
  return norm(data);
}

export async function flagReport(id) {
  if (!isLive) return;
  await sb.rpc('flag_report', { report_id: id });
}

export function subscribe(onInsert) {
  if (!isLive) return () => {};
  const ch = sb
    .channel('reports-live')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'reports' }, (p) => onInsert(norm(p.new)))
    .subscribe();
  return () => sb.removeChannel(ch);
}

// ---------- BITÁCORA (familias) ----------
const normCase = (r) => ({
  id: r.id,
  ts: Date.parse(r.created_at),
  lat: r.lat,
  lng: r.lng,
  name: r.name,
  members: r.members,
  needs: r.needs || [],
  note: r.note || '',
  ref: r.ref || '',
  place: r.place || ''
});

const CASES_KEY = 'ayuda-manta-cases-v1';
function casesDemo() {
  try {
    const saved = JSON.parse(localStorage.getItem(CASES_KEY) || 'null');
    if (saved) return saved;
  } catch {}
  const m = (min) => new Date(Date.now() - min * 60000).toISOString();
  const seed = [
    { id: 'c1', created_at: m(50), lat: -0.9631, lng: -80.7142, name: 'Familia de ejemplo', members: 5, needs: ['Colchones', 'Ropa'], note: 'Dato de ejemplo', ref: '', place: 'Dato de ejemplo' }
  ];
  localStorage.setItem(CASES_KEY, JSON.stringify(seed));
  return seed;
}

export async function loadCases() {
  if (!isLive) return casesDemo().map(normCase).sort((a, b) => b.ts - a.ts);
  const { data, error } = await sb
    .from('cases')
    .select('id,created_at,lat,lng,name,members,needs,note,ref,place')
    .is('attended_at', null)
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) throw error;
  return data.map(normCase);
}

export async function addCase(c) {
  const payload = {
    lat: +c.lat.toFixed(6),
    lng: +c.lng.toFixed(6),
    name: c.name.trim().slice(0, 80),
    members: Math.max(1, Math.min(40, Math.round(c.members))),
    needs: c.needs.filter((x) => ITEMS.includes(x)),
    note: c.note.trim().slice(0, 280) || null,
    ref: c.ref.trim().slice(0, 120) || null,
    place: (c.place || '').slice(0, 160) || null
  };
  if (!isLive) {
    const row = { id: 'c' + Date.now(), created_at: new Date().toISOString(), ...payload };
    localStorage.setItem(CASES_KEY, JSON.stringify([row, ...casesDemo()]));
    return normCase(row);
  }
  const { data, error } = await sb.from('cases').insert(payload).select().single();
  if (error) throw error;
  const phone = (c.phone || '').trim();
  if (phone.length >= 6) {
    // El teléfono va a otra tabla que la página no puede leer. Si falla, el caso igual queda guardado.
    await sb.from('case_contacts').insert({ case_id: data.id, phone: phone.slice(0, 20) });
  }
  return normCase(data);
}

export async function attendCase(id) {
  if (!isLive) {
    localStorage.setItem(CASES_KEY, JSON.stringify(casesDemo().filter((x) => x.id !== id)));
    return;
  }
  const { error } = await sb.rpc('attend_case', { case_id: id });
  if (error) throw error;
}

export async function flagCase(id) {
  if (!isLive) return;
  await sb.rpc('flag_case', { case_id: id });
}

export function subscribeCases(onInsert, onGone) {
  if (!isLive) return () => {};
  const ch = sb
    .channel('cases-live')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'cases' }, (p) => onInsert(normCase(p.new)))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'cases' }, (p) => { if (p.new.attended_at) onGone(p.new.id); })
    .subscribe();
  return () => sb.removeChannel(ch);
}
