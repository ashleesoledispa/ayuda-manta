import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import polygonClipping from 'polygon-clipping';
import {
  ITEMS, MANTA, CELL, buildCells, kindFor, cellOf, cellKey, cellBounds,
  timeFmt, agoFmt, isToday, searchPlaces, suggestPlaces, reversePlace
} from './lib.js';
import { isLive, loadReports, addReport, flagReport, subscribe } from './data.js';

const COLORS = {
  need: { fill: '#c0453d', op: 0.6 },
  ok: { fill: '#3e8e69', op: 0.6 },
  old: { fill: '#c8922f', op: 0.6 }
};
const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY;
// Redondea las esquinas de las zonas unidas para que se vean como manchas y no como cuadros
function smooth(ring, rounds = 2) {
  let pts = ring.slice(0, -1);
  for (let k = 0; k < rounds; k++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    pts = out;
  }
  return [...pts, pts[0]];
}
const FLAG_KEY = 'ayuda-manta-flagged';
const LAST_KEY = 'ayuda-manta-last-send';

const Icon = ({ d, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICONS = {
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  pin: 'M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  close: 'M6 6l12 12M18 6L6 18',
  back: 'M15 5l-7 7 7 7',
  locate: 'M12 2v4M12 18v4M2 12h4M18 12h4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'
};

export default function App() {
  const [reports, setReports] = useState([]);
  const [loadErr, setLoadErr] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [mode, setMode] = useState('need');
  const [item, setItem] = useState('all');
  const [sel, setSel] = useState(null); // { lat, lng, i, j }
  const [selName, setSelName] = useState('');
  const [q, setQ] = useState('');
  const [list, setList] = useState([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [toast, setToast] = useState('');
  const [flagged, setFlagged] = useState(() => {
    try { return JSON.parse(localStorage.getItem(FLAG_KEY) || '[]'); } catch { return []; }
  });

  const mapEl = useRef(null);
  const map = useRef(null);
  const layer = useRef(null);
  const selLayer = useRef(null);
  const markerLayer = useRef(null);
  const nameCache = useRef(new Map());
  const toastTimer = useRef(null);
  const selectRef = useRef(null);

  // ---------- datos ----------
  useEffect(() => {
    loadReports().then(setReports).catch(() => setLoadErr(true));
    const off = subscribe((r) => setReports((prev) => (prev.some((x) => x.id === r.id) ? prev : [r, ...prev])));
    const tick = setInterval(() => setNow(Date.now()), 60000);
    return () => { off(); clearInterval(tick); };
  }, []);

  const cells = useMemo(() => buildCells(reports), [reports]);
  const cellList = useMemo(() => [...cells.values()].map((c) => ({ ...c, kind: kindFor(c, mode, item, now) })), [cells, mode, item, now]);

  const selCell = sel ? cells.get(cellKey(sel.i, sel.j)) || null : null;

  // ---------- mapa ----------
  const select = (lat, lng) => {
    const [i, j] = cellOf(lat, lng);
    setSel({ lat, lng, i, j });
    setOpen(false);
    const k = cellKey(i, j);
    if (nameCache.current.has(k)) { setSelName(nameCache.current.get(k)); return; }
    setSelName('');
    reversePlace(lat, lng).then((n) => {
      nameCache.current.set(k, n);
      setSelName((cur) => (cur === '' ? n : cur));
    });
  };
  selectRef.current = select;

  useEffect(() => {
    const m = L.map(mapEl.current, { zoomControl: false, minZoom: 11, maxZoom: 19, attributionControl: true })
      .setView(MANTA.center, MANTA.zoom);
    if (MAPTILER_KEY) {
      L.tileLayer(`https://api.maptiler.com/maps/dataviz-dark/{z}/{x}/{y}.png?key=${MAPTILER_KEY}`, {
        maxZoom: 20, tileSize: 512, zoomOffset: -1,
        attribution: '&copy; <a href="https://www.maptiler.com/copyright/">MapTiler</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).addTo(m);
    } else {
      // Sin llave: mapa de OpenStreetMap, oscurecido con CSS (ver .tiles-dark en styles.css)
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, className: 'tiles-dark',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).addTo(m);
    }
    L.control.zoom({ position: 'bottomright' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    selLayer.current = L.layerGroup().addTo(m);
    markerLayer.current = L.layerGroup().addTo(m);
    m.on('click', (e) => selectRef.current(e.latlng.lat, e.latlng.lng));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(mapEl.current);
    return () => { ro.disconnect(); m.remove(); };
  }, []);

  useEffect(() => {
    if (!layer.current) return;
    const g = layer.current;
    g.clearLayers();
    const styles = { none: { fill: '#6b6b70', op: 0.12 }, old: COLORS.old, ok: COLORS.ok, need: COLORS.need };
    for (const kind of ['none', 'old', 'ok', 'need']) {
      const polys = cellList.filter((c) => c.kind === kind).map((c) => {
        const [[s0, w], [n, e]] = cellBounds(c.i, c.j);
        return [[[w, s0], [e, s0], [e, n], [w, n], [w, s0]]];
      });
      if (!polys.length) continue;
      let merged;
      try { merged = polygonClipping.union(...polys); } catch { continue; }
      const col = styles[kind];
      L.geoJSON({ type: 'MultiPolygon', coordinates: merged.map((poly) => poly.map((r) => smooth(r))) }, {
        interactive: false,
        style: { color: col.fill, weight: kind === 'none' ? 1 : 2, opacity: kind === 'none' ? 0.35 : 0.95, fillColor: col.fill, fillOpacity: col.op, lineJoin: 'round' }
      }).addTo(g);
    }
  }, [cellList]);

  useEffect(() => {
    if (!selLayer.current) return;
    selLayer.current.clearLayers();
    if (sel) L.rectangle(cellBounds(sel.i, sel.j), { interactive: false, color: '#ffffff', weight: 2, dashArray: '5 4', fill: false }).addTo(selLayer.current);
  }, [sel]);

  const flyTo = (lat, lng, zoom = 17) => {
    map.current?.flyTo([lat, lng], Math.max(map.current.getZoom(), zoom), { duration: 0.8 });
    select(lat, lng);
  };

  // ---------- búsqueda (sugerencias mientras escribes) ----------
  useEffect(() => {
    const t = q.trim();
    if (t.length < 3) { setList([]); setSearching(false); return; }
    setSearching(true);
    const ctrl = new AbortController();
    const id = setTimeout(async () => {
      try { setList(await suggestPlaces(t, ctrl.signal)); }
      catch (e) {
        if (e.name === 'AbortError') return;
        try { setList(await searchPlaces(t)); } catch { setList([]); }
      }
      setSearching(false);
    }, 300);
    return () => { clearTimeout(id); ctrl.abort(); };
  }, [q]);

  const pick = (r) => {
    setQ(r.name);
    setList([]);
    markerLayer.current?.clearLayers();
    L.circleMarker([r.lat, r.lng], { radius: 8, color: '#ffffff', weight: 3, fillColor: '#000000', fillOpacity: 1, interactive: false }).addTo(markerLayer.current);
    flyTo(r.lat, r.lng, 17);
    setOpen(false);
  };
  const clearSearch = () => { setQ(''); setList([]); setOpen(false); markerLayer.current?.clearLayers(); };

  const locate = () => {
    if (!navigator.geolocation) return flash('Tu navegador no permite usar la ubicación.');
    navigator.geolocation.getCurrentPosition(
      (p) => flyTo(p.coords.latitude, p.coords.longitude, 17),
      () => flash('No pude obtener tu ubicación. Toca el mapa para elegir el lugar.'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  function flash(msg) {
    clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(''), 5000);
  }

  // ---------- lista del panel ----------
  const rows = useMemo(() => {
    let list = cellList;
    if (mode === 'need') list = list.filter((c) => (item === 'all' ? c.needs.length > 0 : c.state[item]?.k === 'need'));
    else list = list.filter((c) => (item === 'all' ? c.gots.length > 0 : c.state[item]?.k === 'got'));
    return [...list].sort((a, b) => (mode === 'need' ? a.lastTs - b.lastTs : b.lastGotTs - a.lastGotTs));
  }, [cellList, mode, item]);

  const stats = useMemo(() => {
    const today = reports.filter((r) => isToday(r.ts));
    const needCells = [...cells.values()].filter((c) => c.needs.length).length;
    const counts = ITEMS.map((it) => ({ it, n: [...cells.values()].filter((c) => c.state[it]?.k === 'need').length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
    return { today: today.length, todayZones: new Set(today.map((r) => cellKey(...cellOf(r.lat, r.lng)))).size, needCells, counts };
  }, [reports, cells]);

  const label = item === 'all' ? '' : item.toLowerCase();
  const listTitle = mode === 'need' ? (item === 'all' ? 'Necesitan ayuda ahora' : `Necesitan ${label}`) : (item === 'all' ? 'Ya llegó ayuda' : `Ya llegó ${label}`);

  const onFlag = async (id) => {
    if (flagged.includes(id)) return;
    const next = [...flagged, id];
    setFlagged(next);
    localStorage.setItem(FLAG_KEY, JSON.stringify(next));
    try { await flagReport(id); } catch {}
    flash('Gracias. Revisaremos ese aviso.');
  };

  const title = selName || (selCell?.place) || 'Sector seleccionado';

  return (
    <div className="app">
      <aside className="panel">
        <header className="head">
          <div className="brand">
            <h1>Ayuda Manta</h1>
            <span className={`live ${isLive ? 'on' : ''}`}>{isLive ? 'En vivo' : 'Modo demostración'}</span>
          </div>
        </header>

        <div className="body">
          {loadErr && <p className="warn">No se pudieron cargar los avisos. Revisa tu conexión e intenta de nuevo.</p>}

          {sel && (
            <section className="detail">
              <div className="detailhead">
                <div>
                  <p className="eyebrow">Sector</p>
                  <h2 className="big">{title}</h2>
                </div>
                <button className="icon" onClick={() => setSel(null)} aria-label="Cerrar sector"><Icon d={ICONS.close} /></button>
              </div>
              <p className="muted">
                {selCell ? `Último aviso ${timeFmt(selCell.lastTs)} · ${agoFmt(selCell.lastTs, now)}` : 'Todavía nadie ha avisado aquí.'}
              </p>
              {selCell?.needs.length > 0 && (
                <div className="chips"><span className="tag red">Falta</span>{selCell.needs.map((n) => <span key={n} className="chip red">{n}</span>)}</div>
              )}
              {selCell?.gots.length > 0 && (
                <div className="chips"><span className="tag green">Ya llegó</span>{selCell.gots.map((n) => <span key={n} className="chip green">{n}</span>)}</div>
              )}
              <button className="primary" onClick={() => setShowForm(true)}>Avisar en este sector</button>

              {selCell && (
                <>
                  <h2>Avisos recientes</h2>
                  <ul className="list">
                    {selCell.reports.slice(0, 5).map((r) => (
                      <li key={r.id} className="card">
                        <strong>{timeFmt(r.ts)} <span className="muted">· {agoFmt(r.ts, now)}</span></strong>
                        {r.got.length > 0 && <span className="g">Llegó: {r.got.join(', ')}</span>}
                        {r.need.length > 0 && <span className="r">Falta: {r.need.join(', ')}</span>}
                        {r.note && <span>“{r.note}”</span>}
                        {r.ref && <span className="muted">Referencia: {r.ref}</span>}
                        <button className="link" onClick={() => onFlag(r.id)} disabled={flagged.includes(r.id)}>
                          {flagged.includes(r.id) ? 'Aviso reportado' : 'Reportar aviso falso'}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}

          {!sel && (
            <section>
              <div className="stats" aria-label="Resumen de hoy">
                <div><strong>{stats.today}</strong><span>avisos hoy</span></div>
                <div><strong>{stats.todayZones}</strong><span>sectores con aviso hoy</span></div>
                <div><strong>{stats.needCells}</strong><span>sectores que aún necesitan</span></div>
              </div>
              {stats.counts.length > 0 && (
                <p className="muted small">Lo que más falta: {stats.counts.slice(0, 3).map((c) => `${c.it} (${c.n})`).join(' · ')}</p>
              )}
              <h2>{listTitle}</h2>
              {rows.length === 0 && <p className="muted">{mode === 'need' ? 'Ningún sector reporta esa falta por ahora.' : 'Todavía no hay entregas registradas.'}</p>}
              <ul className="list">
                {rows.map((c) => (
                  <li key={c.key}>
                    <button className="row" onClick={() => flyTo((c.i + 0.5) * CELL, (c.j + 0.5) * CELL, 17)}>
                      <span className="rowmain">
                        <strong>{c.place || 'Sector sin nombre'}</strong>
                        <span className="muted">
                          {[c.needs.length ? `Falta: ${c.needs.join(', ')}` : '', c.gots.length ? `Llegó: ${c.gots.join(', ')}` : ''].filter(Boolean).join(' · ')}
                        </span>
                        <span className="muted small">{agoFmt(mode === 'need' ? c.lastTs : c.lastGotTs, now)}</span>
                      </span>
                      <span className={`dot ${c.kind}`} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="muted small hint">Toca cualquier lugar del mapa para ver o registrar un sector. Cada zona se marca de a unos 130 metros.</p>
            </section>
          )}
        </div>

        <footer className="credits">
          <span>Página creada por</span>
          <img src="/rotary.png" alt="Rotary Club de Manta Spondylus" height="30" />
          <img src="/rotaract.png" alt="Rotaract Club de Umiña" height="30" />
        </footer>
      </aside>

      <main className="mapwrap">
        <div id="map" ref={mapEl} aria-label="Mapa de Manta" />
        <div className="filters">
          <div className="msearch">
            <form onSubmit={(e) => { e.preventDefault(); if (list[0]) pick(list[0]); }} role="search">
              <Icon d={ICONS.search} />
              <label htmlFor="q" className="sr">Buscar un lugar, barrio o calle en Manta</label>
              <input id="q" type="text" role="combobox" aria-expanded={open && q.trim().length >= 3} aria-controls="sugg" placeholder="Buscar un lugar, barrio o calle en Manta" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} autoComplete="off" />
              {q && <button type="button" className="clr" aria-label="Borrar búsqueda" onClick={clearSearch}><Icon d={ICONS.close} /></button>}
            </form>
            {open && q.trim().length >= 3 && (
              <ul id="sugg" className="sugg">
                {searching && list.length === 0 && <li className="note">Buscando…</li>}
                {!searching && list.length === 0 && <li className="note">No encontré ese lugar. Prueba con otro nombre o toca el mapa.</li>}
                {list.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => pick(r)}>
                      <Icon d={ICONS.pin} />
                      <span><strong>{r.name}</strong><span className="muted">{r.detail}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="chiprows">
          <div className="seg" role="group" aria-label="Qué mostrar en el mapa">
            <button className={mode === 'need' ? 'on need' : ''} aria-pressed={mode === 'need'} onClick={() => setMode('need')}>Dónde falta</button>
            <button className={mode === 'ok' ? 'on ok' : ''} aria-pressed={mode === 'ok'} onClick={() => setMode('ok')}>Dónde ya llegó</button>
          </div>
          <div className="itemrow" role="group" aria-label="Filtrar por tipo de ayuda">
            {['all', ...ITEMS].map((it) => (
              <button key={it} className={`pill ${item === it ? 'on' : ''}`} aria-pressed={item === it} onClick={() => setItem(it)}>
                {it === 'all' ? 'Todo' : it}
              </button>
            ))}
          </div>
          </div>
        </div>
        <button className="locate" onClick={locate} aria-label="Usar mi ubicación"><Icon d={ICONS.locate} size={20} /></button>
        <div className="legend" aria-hidden="true">
          <span><i className="sw need" />Falta</span>
          <span><i className="sw ok" />Llegó</span>
          <span><i className="sw old" />Hace +3 h</span>
        </div>
        {toast && <div className="toast" role="status">{toast}</div>}
      </main>

      {showForm && sel && (
        <ReportForm
          sel={sel}
          name={title}
          onClose={() => setShowForm(false)}
          onSent={(r) => {
            setReports((prev) => (prev.some((x) => x.id === r.id) ? prev : [r, ...prev]));
            setShowForm(false);
            flash(`Listo. Quedó registrado a las ${timeFmt(r.ts)}. Gracias por ayudar.`);
          }}
          onError={flash}
        />
      )}
    </div>
  );
}

function ReportForm({ sel, name, onClose, onSent, onError }) {
  const [got, setGot] = useState([]);
  const [need, setNeed] = useState([]);
  const [ref, setRef] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const toggle = (list, setList, other, setOther, it) => {
    setList(list.includes(it) ? list.filter((x) => x !== it) : [...list, it]);
    setOther(other.filter((x) => x !== it));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!got.length && !need.length && !note.trim()) { setErr('Elige qué llegó, qué falta o escribe un comentario.'); return; }
    const last = Number(localStorage.getItem(LAST_KEY) || 0);
    if (Date.now() - last < 20000) { setErr('Espera unos segundos antes de enviar otro aviso.'); return; }
    setBusy(true);
    try {
      const r = await addReport({ lat: sel.lat, lng: sel.lng, got, need, note, ref, place: name === 'Sector seleccionado' ? '' : name });
      localStorage.setItem(LAST_KEY, String(Date.now()));
      onSent(r);
    } catch {
      setBusy(false);
      onError('No se pudo enviar el aviso. Revisa tu conexión e intenta otra vez.');
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ft">
      <form className="sheet" onSubmit={submit}>
        <div className="sheethead">
          <button type="button" className="back" onClick={onClose}><Icon d={ICONS.back} /> Volver</button>
          <h2 id="ft" className="big">{name === 'Sector seleccionado' ? 'Avisar en este sector' : `Avisar en ${name}`}</h2>
          <p className="muted">La hora se guarda sola al enviar.</p>
        </div>
        <div className="sheetbody">
          <fieldset>
            <legend className="g">Ya llegó (toca lo que dejaste)</legend>
            <div className="chips">
              {ITEMS.map((it) => (
                <button type="button" key={it} aria-pressed={got.includes(it)} className={`pill big green ${got.includes(it) ? 'on' : ''}`} onClick={() => toggle(got, setGot, need, setNeed, it)}>{got.includes(it) ? '✓ ' : ''}{it}</button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="r">Todavía falta (toca lo que se necesita)</legend>
            <div className="chips">
              {ITEMS.map((it) => (
                <button type="button" key={it} aria-pressed={need.includes(it)} className={`pill big red ${need.includes(it) ? 'on' : ''}`} onClick={() => toggle(need, setNeed, got, setGot, it)}>{need.includes(it) ? '✓ ' : ''}{it}</button>
              ))}
            </div>
          </fieldset>
          <label className="field"><span>¿En qué parte exacta? <span className="muted">(opcional)</span></span>
            <input value={ref} maxLength={120} onChange={(e) => setRef(e.target.value)} placeholder="Calle, manzana o referencia" />
          </label>
          <label className="field"><span>Comentario <span className="muted">(opcional)</span></span>
            <textarea value={note} maxLength={280} onChange={(e) => setNote(e.target.value)} placeholder="Ej: entregué 60 almuerzos, pero faltan colchones" rows={3} />
          </label>
          {err && <p className="warn" role="alert">{err}</p>}
        </div>
        <div className="sheetfoot">
          <button className="primary" type="submit" disabled={busy}>{busy ? 'Enviando…' : 'Enviar aviso'}</button>
        </div>
      </form>
    </div>
  );
}
