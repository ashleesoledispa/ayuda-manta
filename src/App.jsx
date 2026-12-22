import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import polygonClipping from 'polygon-clipping';
import {
  ITEMS, MANTA, CELL, buildCells, kindFor, cellOf, cellKey, cellBounds,
  timeFmt, agoFmt, WINDOW_MS, searchPlaces, suggestPlaces, reversePlace
} from './lib.js';
import {
  isLive, loadReports, addReport, flagReport, subscribe,
  loadCases, addCase, attendCase, flagCase, subscribeCases
} from './data.js';

const COLORS = {
  need: { fill: '#c0453d', op: 0.6 },
  ok: { fill: '#3e8e69', op: 0.6 },
  old: { fill: '#c8922f', op: 0.6 }
};
const BLUE = '#4aa3c7';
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
const FLAGC_KEY = 'ayuda-manta-flagged-cases';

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
  const [tab, setTab] = useState('avisos'); // 'avisos' | 'bitacora'
  const [mode, setMode] = useState('all'); // 'all' | 'need' | 'ok'
  const [item, setItem] = useState('all');
  const [cases, setCases] = useState([]);
  const [casesErr, setCasesErr] = useState(false);
  const [selCaseId, setSelCaseId] = useState(null);
  const [pin, setPin] = useState(null); // punto elegido para registrar una familia
  const [pinName, setPinName] = useState('');
  const [showCaseForm, setShowCaseForm] = useState(false);
  const [confirmAttend, setConfirmAttend] = useState(false);
  const [flaggedCases, setFlaggedCases] = useState(() => {
    try { return JSON.parse(localStorage.getItem(FLAGC_KEY) || '[]'); } catch { return []; }
  });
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
  const pinRef = useRef(null);
  const tabRef = useRef('avisos');
  const bodyRef = useRef(null);
  const caseLayer = useRef(null);
  const pinLayer = useRef(null);
  tabRef.current = tab;

  // ---------- datos ----------
  useEffect(() => {
    loadReports().then(setReports).catch(() => setLoadErr(true));
    const off = subscribe((r) => setReports((prev) => (prev.some((x) => x.id === r.id) ? prev : [r, ...prev])));
    loadCases().then(setCases).catch(() => setCasesErr(true));
    const offC = subscribeCases(
      (c) => setCases((prev) => (prev.some((x) => x.id === c.id) ? prev : [c, ...prev])),
      (id) => setCases((prev) => prev.filter((x) => x.id !== id))
    );
    const tick = setInterval(() => setNow(Date.now()), 60000);
    return () => { off(); offC(); clearInterval(tick); };
  }, []);

  // Los avisos duran 24 horas: el que tenga más de 24 h deja de verse solo.
  const since = now - WINDOW_MS;
  const todays = useMemo(() => reports.filter((r) => r.ts >= since), [reports, since]);
  const cells = useMemo(() => buildCells(todays), [todays]);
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
    caseLayer.current = L.layerGroup().addTo(m);
    pinLayer.current = L.layerGroup().addTo(m);
    markerLayer.current = L.layerGroup().addTo(m);
    m.on('click', (e) => (tabRef.current === 'avisos' ? selectRef : pinRef).current(e.latlng.lat, e.latlng.lng));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(mapEl.current);
    return () => { ro.disconnect(); m.remove(); };
  }, []);

  useEffect(() => {
    if (!layer.current) return;
    const g = layer.current;
    g.clearLayers();
    if (tab !== 'avisos') return;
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
  }, [cellList, tab]);

  useEffect(() => {
    if (!selLayer.current) return;
    selLayer.current.clearLayers();
    if (tab === 'avisos' && sel) L.rectangle(cellBounds(sel.i, sel.j), { interactive: false, color: '#ffffff', weight: 2, dashArray: '5 4', fill: false }).addTo(selLayer.current);
  }, [sel, tab]);

  // Bitácora: un punto celeste por familia registrada
  const visibleCases = useMemo(
    () => cases.filter((c) => item === 'all' || c.needs.includes(item)).sort((a, b) => b.ts - a.ts),
    [cases, item]
  );
  useEffect(() => {
    if (!caseLayer.current) return;
    const g = caseLayer.current;
    g.clearLayers();
    if (tab !== 'bitacora') return;
    for (const c of visibleCases) {
      const on = c.id === selCaseId;
      L.circleMarker([c.lat, c.lng], {
        radius: on ? 12 : 9, color: on ? '#ffffff' : '#06222e', weight: on ? 3 : 2,
        fillColor: BLUE, fillOpacity: 0.95, bubblingMouseEvents: false
      }).on('click', () => selectCase(c.id)).addTo(g);
    }
  }, [visibleCases, tab, selCaseId]);
  useEffect(() => {
    if (!pinLayer.current) return;
    pinLayer.current.clearLayers();
    if (tab === 'bitacora' && pin) L.circleMarker([pin.lat, pin.lng], { radius: 10, color: BLUE, weight: 4, fillColor: '#ffffff', fillOpacity: 1, interactive: false }).addTo(pinLayer.current);
  }, [pin, tab]);

  // Al abrir o cerrar un detalle, el panel vuelve arriba (así el botón Volver siempre se ve)
  useEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [tab, sel?.i, sel?.j, selCaseId, pin]);

  const choosePin = (lat, lng) => {
    setPin({ lat, lng });
    setSelCaseId(null);
    setOpen(false);
    setPinName('');
    reversePlace(lat, lng).then((n) => setPinName(n));
  };
  pinRef.current = choosePin;
  function selectCase(id) {
    const c = cases.find((x) => x.id === id);
    setSelCaseId(id);
    setPin(null);
    setConfirmAttend(false);
    if (c) map.current?.flyTo([c.lat, c.lng], Math.max(map.current.getZoom(), 17), { duration: 0.6 });
  }
  const switchTab = (t) => {
    if (t === tab) return;
    setTab(t); setSel(null); setSelCaseId(null); setPin(null); setOpen(false);
  };

  const flyTo = (lat, lng, zoom = 17) => {
    map.current?.flyTo([lat, lng], Math.max(map.current.getZoom(), zoom), { duration: 0.8 });
    if (tabRef.current === 'avisos') select(lat, lng); else choosePin(lat, lng);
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

  // ---------- lista del panel (avisos) ----------
  const rows = useMemo(() => {
    const ts = (c) => (mode === 'ok' ? c.lastGotTs : c.lastTs);
    return cellList.filter((c) => c.kind !== 'none').sort((a, b) => ts(b) - ts(a));
  }, [cellList, mode]);

  const stats = useMemo(() => {
    const all = [...cells.values()];
    return {
      today: todays.length,
      needCells: all.filter((c) => c.needs.length).length,
      okCells: all.filter((c) => c.gots.length).length
    };
  }, [todays, cells]);

  const label = item === 'all' ? '' : ` de ${item.toLowerCase()}`;
  const listTitle = mode === 'need' ? `Dónde falta${label}` : mode === 'ok' ? `Dónde ya llegó${label}` : `Avisos de las últimas 24 h${label}`;
  const emptyMsg = mode === 'need' ? 'En las últimas 24 h ningún sector reporta esa falta.' : mode === 'ok' ? 'En las últimas 24 h no hay entregas registradas.' : 'No hay avisos en las últimas 24 h. Toca el mapa para registrar el primero.';

  const onFlag = async (id) => {
    if (flagged.includes(id)) return;
    const next = [...flagged, id];
    setFlagged(next);
    localStorage.setItem(FLAG_KEY, JSON.stringify(next));
    try { await flagReport(id); } catch {}
    flash('Gracias. Revisaremos ese aviso.');
  };
  const onFlagCase = async (id) => {
    if (flaggedCases.includes(id)) return;
    const next = [...flaggedCases, id];
    setFlaggedCases(next);
    localStorage.setItem(FLAGC_KEY, JSON.stringify(next));
    try { await flagCase(id); } catch {}
    flash('Gracias. Revisaremos ese registro.');
  };
  const onAttend = async (id) => {
    try {
      await attendCase(id);
      setCases((prev) => prev.filter((x) => x.id !== id));
      setSelCaseId(null);
      setConfirmAttend(false);
      flash('Listo. La familia ya no aparece en la bitácora.');
    } catch { flash('No se pudo actualizar. Intenta otra vez.'); }
  };

  const title = selName || (selCell?.place) || 'Sector seleccionado';
  const selCase = selCaseId ? cases.find((c) => c.id === selCaseId) || null : null;
  const pinTitle = pinName || 'Lugar elegido en el mapa';

  const needChips = (arr, cls) => arr.map((n) => <span key={n} className={`chip ${cls}`}>{n}</span>);

  return (
    <div className="app">
      <aside className="panel">
        <header className="head">
          <div className="brand">
            <h1>Ayuda Manta</h1>
            <span className={`live ${isLive ? 'on' : ''}`}>{isLive ? 'En vivo' : 'Modo demostración'}</span>
          </div>
          <div className="tabs" role="tablist" aria-label="Módulos">
            <button role="tab" aria-selected={tab === 'avisos'} className={tab === 'avisos' ? 'on' : ''} onClick={() => switchTab('avisos')}>Avisos</button>
            <button role="tab" aria-selected={tab === 'bitacora'} className={tab === 'bitacora' ? 'on blue' : ''} onClick={() => switchTab('bitacora')}>Bitácora{cases.length ? ` (${cases.length})` : ''}</button>
          </div>
        </header>

        <div className="body" ref={bodyRef}>
          {tab === 'avisos' && loadErr && <p className="warn">No se pudieron cargar los avisos. Revisa tu conexión e intenta de nuevo.</p>}
          {tab === 'bitacora' && casesErr && <p className="warn">La bitácora todavía no está activada en la base de datos. Falta ejecutar bitacora.sql en Supabase.</p>}

          {/* ======== AVISOS ======== */}
          {tab === 'avisos' && sel && (
            <section className="detail">
              <button className="backbar" onClick={() => setSel(null)}><Icon d={ICONS.back} /> Volver a la lista</button>
              <p className="eyebrow">Sector</p>
              <h2 className="big">{title}</h2>
              <p className="muted">
                {selCell ? `Último aviso: ${timeFmt(selCell.lastTs)} · ${agoFmt(selCell.lastTs, now)}` : 'En las últimas 24 h nadie ha avisado aquí.'}
              </p>
              {selCell?.needs.length > 0 && <div className="chips"><span className="tag red">Falta</span>{needChips(selCell.needs, 'red')}</div>}
              {selCell?.gots.length > 0 && <div className="chips"><span className="tag green">Ya llegó</span>{needChips(selCell.gots, 'green')}</div>}
              <button className="primary" onClick={() => setShowForm(true)}>Avisar en este sector</button>

              {selCell && (
                <>
                  <h2>Avisos de las últimas 24 h</h2>
                  <ul className="list">
                    {[...selCell.reports].sort((a, b) => b.ts - a.ts).slice(0, 20).map((r) => (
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

          {tab === 'avisos' && !sel && (
            <section>
              <div className="stats" aria-label="Resumen de las últimas 24 horas">
                <div><strong>{stats.today}</strong><span>avisos en 24 h</span></div>
                <div><strong>{stats.needCells}</strong><span>sectores donde falta</span></div>
                <div><strong>{stats.okCells}</strong><span>sectores con ayuda</span></div>
              </div>
              <p className="muted small hint">Se muestran los avisos de las últimas 24 horas; los más viejos se borran solos.</p>
              <h2>{listTitle}</h2>
              {rows.length === 0 && <p className="muted">{emptyMsg}</p>}
              <ul className="list">
                {rows.map((c) => (
                  <li key={c.key}>
                    <button className="row" onClick={() => flyTo((c.i + 0.5) * CELL, (c.j + 0.5) * CELL, 17)}>
                      <span className="rowmain">
                        <strong>{c.place || 'Sector sin nombre'}</strong>
                        <span className="muted">
                          {[c.needs.length ? `Falta: ${c.needs.join(', ')}` : '', c.gots.length ? `Llegó: ${c.gots.join(', ')}` : ''].filter(Boolean).join(' · ')}
                        </span>
                        <span className="muted small">{agoFmt(mode === 'ok' ? c.lastGotTs : c.lastTs, now)}</span>
                      </span>
                      <span className={`dot ${c.kind}`} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="muted small hint">Toca un lugar del mapa para ver o registrar un aviso.</p>
            </section>
          )}

          {/* ======== BITÁCORA ======== */}
          {tab === 'bitacora' && selCase && (
            <section className="detail">
              <button className="backbar" onClick={() => setSelCaseId(null)}><Icon d={ICONS.back} /> Volver a la lista</button>
              <p className="eyebrow blue">Familia</p>
              <h2 className="big">{selCase.name}</h2>
              <p className="muted">{selCase.members} {selCase.members === 1 ? 'persona' : 'personas'} · registrada {timeFmt(selCase.ts)} · {agoFmt(selCase.ts, now)}</p>
              <div className="chips"><span className="tag blue">Necesitan</span>{needChips(selCase.needs, 'blue')}</div>
              {selCase.note && <p className="quote">“{selCase.note}”</p>}
              {selCase.ref && <p className="muted">Referencia: {selCase.ref}</p>}
              {selCase.place && <p className="muted">Sector: {selCase.place}</p>}
              {!confirmAttend ? (
                <button className="primary" onClick={() => setConfirmAttend(true)}>Ya fue atendida</button>
              ) : (
                <div className="confirm">
                  <p>¿Ya recibieron lo que necesitaban? Dejará de aparecer en la bitácora.</p>
                  <button className="primary" onClick={() => onAttend(selCase.id)}>Sí, ya fue atendida</button>
                  <button className="ghost" onClick={() => setConfirmAttend(false)}>Cancelar</button>
                </div>
              )}
              <button className="link" onClick={() => onFlagCase(selCase.id)} disabled={flaggedCases.includes(selCase.id)}>
                {flaggedCases.includes(selCase.id) ? 'Registro reportado' : 'Reportar dato falso'}
              </button>
            </section>
          )}

          {tab === 'bitacora' && !selCase && pin && (
            <section className="detail">
              <button className="backbar" onClick={() => setPin(null)}><Icon d={ICONS.back} /> Cancelar</button>
              <p className="eyebrow blue">Nueva familia</p>
              <h2 className="big">{pinTitle}</h2>
              <p className="muted">Este es el lugar que marcaste en el mapa. Si no es exacto, toca otro punto.</p>
              <button className="primary blue" onClick={() => setShowCaseForm(true)}>Registrar familia aquí</button>
            </section>
          )}

          {tab === 'bitacora' && !selCase && !pin && (
            <section>
              <div className="howto">
                <strong>Para registrar una familia</strong>
                <span>Toca en el mapa el lugar donde está y completa sus datos.</span>
              </div>
              <h2>Familias registradas{item === 'all' ? '' : ` que necesitan ${item.toLowerCase()}`} ({visibleCases.length})</h2>
              {visibleCases.length === 0 && !casesErr && <p className="muted">Todavía no hay familias registradas{item === 'all' ? '' : ' con esa necesidad'}.</p>}
              <ul className="list">
                {visibleCases.map((c) => (
                  <li key={c.id}>
                    <button className="row" onClick={() => selectCase(c.id)}>
                      <span className="rowmain">
                        <strong>{c.name} · {c.members} {c.members === 1 ? 'persona' : 'personas'}</strong>
                        <span className="muted">Necesitan: {c.needs.join(', ')}</span>
                        <span className="muted small">{c.place ? `${c.place} · ` : ''}{agoFmt(c.ts, now)}</span>
                      </span>
                      <span className="dot blue" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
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
            {tab === 'avisos' && (
              <div className="seg three" role="group" aria-label="Qué mostrar en el mapa">
                <button className={mode === 'all' ? 'on' : ''} aria-pressed={mode === 'all'} onClick={() => setMode('all')}>General</button>
                <button className={mode === 'need' ? 'on need' : ''} aria-pressed={mode === 'need'} onClick={() => setMode('need')}>Dónde falta</button>
                <button className={mode === 'ok' ? 'on ok' : ''} aria-pressed={mode === 'ok'} onClick={() => setMode('ok')}>Dónde ya llegó</button>
              </div>
            )}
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
          {tab === 'avisos' ? (
            <>
              <span><i className="sw need" />Falta</span>
              <span><i className="sw ok" />Llegó</span>
              <span><i className="sw old" />Hace +3 h</span>
            </>
          ) : (
            <span><i className="sw blue" />Familia registrada</span>
          )}
        </div>
        {tab === 'bitacora' && !pin && !selCase && <div className="maphint">Toca el mapa para marcar dónde está una familia</div>}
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

      {showCaseForm && pin && (
        <CaseForm
          pin={pin}
          name={pinName}
          onClose={() => setShowCaseForm(false)}
          onSent={(c) => {
            setCases((prev) => (prev.some((x) => x.id === c.id) ? prev : [c, ...prev]));
            setShowCaseForm(false);
            setPin(null);
            setSelCaseId(c.id);
            flash('Listo. La familia quedó registrada en la bitácora.');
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

function CaseForm({ pin, name, onClose, onSent, onError }) {
  const [who, setWho] = useState('');
  const [members, setMembers] = useState('');
  const [phone, setPhone] = useState('');
  const [needs, setNeeds] = useState([]);
  const [ref, setRef] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    const n = parseInt(members, 10);
    if (who.trim().length < 2) { setErr('Escribe el nombre de la persona o familia.'); return; }
    if (!n || n < 1 || n > 40) { setErr('Escribe cuántas personas son (de 1 a 40).'); return; }
    if (!needs.length) { setErr('Elige al menos una cosa que necesiten.'); return; }
    if (phone.trim() && phone.replace(/\D/g, '').length < 6) { setErr('Revisa el teléfono o déjalo vacío.'); return; }
    const last = Number(localStorage.getItem(LAST_KEY) || 0);
    if (Date.now() - last < 20000) { setErr('Espera unos segundos antes de registrar otro caso.'); return; }
    setBusy(true);
    try {
      const c = await addCase({ lat: pin.lat, lng: pin.lng, name: who, members: n, phone, needs, note, ref, place: name });
      localStorage.setItem(LAST_KEY, String(Date.now()));
      onSent(c);
    } catch {
      setBusy(false);
      onError('No se pudo registrar. Revisa tu conexión e intenta otra vez.');
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ct">
      <form className="sheet" onSubmit={submit}>
        <div className="sheethead">
          <button type="button" className="back" onClick={onClose}><Icon d={ICONS.back} /> Volver</button>
          <h2 id="ct" className="big">Registrar familia</h2>
          <p className="muted">{name || 'Lugar elegido en el mapa'}</p>
        </div>
        <div className="sheetbody">
          <label className="field"><span>Nombre de la persona o familia</span>
            <input value={who} maxLength={80} onChange={(e) => setWho(e.target.value)} placeholder="Ej: Familia Zambrano" autoComplete="off" />
            <span className="muted small">Este nombre se mostrará en la página.</span>
          </label>
          <label className="field"><span>¿Cuántas personas son?</span>
            <input type="number" inputMode="numeric" min="1" max="40" value={members} onChange={(e) => setMembers(e.target.value)} placeholder="Ej: 5" />
          </label>
          <fieldset>
            <legend className="b">¿Qué necesitan? (toca lo que haga falta)</legend>
            <div className="chips">
              {ITEMS.map((it) => (
                <button type="button" key={it} aria-pressed={needs.includes(it)} className={`pill big blue ${needs.includes(it) ? 'on' : ''}`}
                  onClick={() => setNeeds(needs.includes(it) ? needs.filter((x) => x !== it) : [...needs, it])}>{needs.includes(it) ? '✓ ' : ''}{it}</button>
              ))}
            </div>
          </fieldset>
          <label className="field"><span>Teléfono de contacto <span className="muted">(opcional)</span></span>
            <input type="tel" inputMode="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} placeholder="Ej: 0991234567" />
            <span className="muted small">No se muestra en la página. Solo lo ven los coordinadores.</span>
          </label>
          <label className="field"><span>¿En qué parte exacta? <span className="muted">(opcional)</span></span>
            <input value={ref} maxLength={120} onChange={(e) => setRef(e.target.value)} placeholder="Calle, manzana o referencia" />
          </label>
          <label className="field"><span>Comentario <span className="muted">(opcional)</span></span>
            <textarea value={note} maxLength={280} onChange={(e) => setNote(e.target.value)} placeholder="Ej: hay una persona mayor y dos niños pequeños" rows={3} />
          </label>
          {err && <p className="warn" role="alert">{err}</p>}
        </div>
        <div className="sheetfoot">
          <button className="primary blue" type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Guardar en la bitácora'}</button>
        </div>
      </form>
    </div>
  );
}
