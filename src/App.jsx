import { useEffect, useMemo, useRef, useState } from 'react'
import {
  loadInventario,
  saveInventario,
  loadAjustes,
  saveAjustes,
  loadRespaldo,
  saveRespaldo,
  pedirPersistencia,
} from './db.js'

const PAGE = 60

const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

const MODOS = [
  { id: 'todo', label: 'Todo' },
  { id: 'codigo', label: 'Código' },
  { id: 'casillero', label: 'Casillero' },
]

const fmtNum = (n) => Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 })
const fmtDif = (d) => (d > 0 ? '+' : d < 0 ? '−' : '') + fmtNum(Math.abs(d))
// redondeo a 2 decimales para que 0.1 + 0.2 no deje basura
const r2 = (n) => Math.round(n * 100) / 100

function fmtFecha(s) {
  if (!s) return ''
  const [f, h] = s.split(' ')
  const [y, m, d] = f.split('-')
  return `${d}/${m}/${y} ${h?.slice(0, 5) ?? ''}`.trim()
}

// fecha/hora local en el mismo formato que "generado" de la PC
function ahora() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

// 'YYYY-MM-DD HH:MM:SS' → 'YYYYMMDD-HHMM' para nombres de archivo
const sello = (f) => f.replace(/[-:]/g, '').replace(' ', '-').slice(0, 13)

const parseNum = (s) => {
  const t = String(s).trim().replace(',', '.')
  if (t === '') return NaN
  return Number(t)
}

export default function App() {
  const [data, setData] = useState(null) // { generado, items }
  const [ajustes, setAjustes] = useState({}) // { codigo: { b, n, t, e } }
  const [respaldo, setRespaldo] = useState(null) // fecha del último respaldo
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [aviso, setAviso] = useState('')
  const [q, setQ] = useState('')
  const [modo, setModo] = useState('todo')
  const [limite, setLimite] = useState(PAGE)
  const [editando, setEditando] = useState(null) // item
  const [verAjustes, setVerAjustes] = useState(false)
  const fileRef = useRef(null)

  useEffect(() => {
    Promise.all([loadInventario(), loadAjustes(), loadRespaldo()])
      .then(([d, a, r]) => {
        setData(d ?? null)
        setAjustes(a)
        setRespaldo(r ?? null)
      })
      .catch(() => setError('No se pudo leer la base local.'))
      .finally(() => setCargando(false))
  }, [])

  // evita que la lista de atrás se desplace con una hoja abierta
  useEffect(() => {
    document.body.style.overflow = editando || verAjustes ? 'hidden' : ''
  }, [editando, verAjustes])

  // índice de búsqueda precalculado una vez por importación
  const indexado = useMemo(
    () =>
      (data?.items ?? []).map((it) => ({
        it,
        todo: norm(`${it.c} ${it.d} ${it.k}`),
        codigo: norm(it.c),
        casillero: norm(it.k),
      })),
    [data],
  )

  const porCodigo = useMemo(() => new Map((data?.items ?? []).map((it) => [it.c, it])), [data])

  const resultados = useMemo(() => {
    const tokens = norm(q).split(/\s+/).filter(Boolean)
    if (!tokens.length) return indexado
    return indexado.filter((r) => tokens.every((t) => r[modo].includes(t)))
  }, [indexado, q, modo])

  useEffect(() => setLimite(PAGE), [q, modo])

  const listaAjustes = useMemo(
    () => Object.entries(ajustes).sort((a, b) => b[1].t.localeCompare(a[1].t)),
    [ajustes],
  )
  const sinExportar = listaAjustes.filter(([, a]) => !a.e).length

  async function guardarAjustes(nuevo) {
    setAjustes(nuevo)
    try {
      await saveAjustes(nuevo)
      pedirPersistencia()
    } catch {
      setError('No se pudo guardar el ajuste en el teléfono.')
    }
  }

  function ajustar(it, n) {
    const prev = ajustes[it.c]
    const b = prev ? prev.b : it.s
    const nuevo = { ...ajustes }
    if (n === b) delete nuevo[it.c] // volvió al valor de la PC: no hay ajuste
    else nuevo[it.c] = { b, n, t: ahora(), e: false }
    guardarAjustes(nuevo)
  }

  function descartar(c) {
    const nuevo = { ...ajustes }
    delete nuevo[c]
    guardarAjustes(nuevo)
  }

  async function importar(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError('')
    setAviso('')
    let json
    try {
      json = JSON.parse(await file.text())
      if (!Array.isArray(json.items)) throw new Error('formato')
    } catch {
      setError('El archivo no es válido. Usá el repuestos.json exportado desde la app de escritorio.')
      return
    }
    if (json.tipo === 'respaldo') {
      // restaura tal cual: inventario + ajustes (con su estado de exportado)
      try {
        const inv = { generado: json.generado, items: json.items }
        const aj = json.ajustes && typeof json.ajustes === 'object' ? json.ajustes : {}
        await saveInventario(inv)
        await guardarAjustes(aj)
        pedirPersistencia()
        setData(inv)
        const n = Object.keys(aj).length
        setAviso(`Respaldo del ${fmtFecha(json.respaldo)} restaurado (${n} ajuste${n === 1 ? '' : 's'}).`)
      } catch {
        setError('No se pudo restaurar el respaldo.')
      }
      return
    }
    try {
      await saveInventario(json)
      // Los ajustes ya exportados se asumen aplicados en la PC antes de este export.
      // También se descartan los que la PC ya refleja (mismo stock).
      const stockPC = new Map(json.items.map((it) => [it.c, it.s]))
      const quedan = {}
      for (const [c, a] of Object.entries(ajustes)) {
        if (a.e || !stockPC.has(c) || stockPC.get(c) === a.n) continue
        quedan[c] = a
      }
      await guardarAjustes(quedan)
      pedirPersistencia()
      setData(json)
      const n = Object.keys(quedan).length
      if (n) setAviso(`Se mantienen ${n} ajuste${n > 1 ? 's' : ''} sin exportar.`)
    } catch {
      setError('No se pudo guardar el archivo en el teléfono.')
    }
  }

  async function exportar() {
    setError('')
    const todos = listaAjustes.filter(([, a]) => !a.e)
    const lote = todos.length ? todos : listaAjustes // si ya estaban todos exportados, reenvía
    if (!lote.length) return
    const payload = {
      tipo: 'ajustes-stock',
      generado: ahora(),
      datos_del: data?.generado ?? '',
      ajustes: lote.map(([c, a]) => ({ c, b: a.b, n: a.n, t: a.t })),
    }
    if (!(await compartir(`ajustes-${sello(payload.generado)}.json`, JSON.stringify(payload, null, 1)))) return
    const nuevo = { ...ajustes }
    for (const [c] of lote) nuevo[c] = { ...nuevo[c], e: true }
    guardarAjustes(nuevo)
  }

  // Comparte un archivo con el menú de iOS (o lo descarga). Devuelve true si se envió.
  async function compartir(nombre, texto) {
    setError('')
    const file = new File([texto], nombre, { type: 'application/json' })
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: nombre })
      } else {
        const url = URL.createObjectURL(file)
        const a = Object.assign(document.createElement('a'), { href: url, download: nombre })
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 10000)
      }
      return true
    } catch (err) {
      if (err?.name !== 'AbortError') setError('No se pudo exportar el archivo.')
      return false
    }
  }

  // Respaldo completo: inventario + ajustes, restaurable con "Actualizar".
  async function respaldar() {
    if (!data) return
    const f = ahora()
    const payload = { tipo: 'respaldo', respaldo: f, generado: data.generado, items: data.items, ajustes }
    if (!(await compartir(`repuestos-respaldo-${sello(f)}.json`, JSON.stringify(payload)))) return
    setRespaldo(f)
    saveRespaldo(f).catch(() => {})
  }

  const importBtn = (label, cls = '') => (
    <button className={`btn ${cls}`} onClick={() => fileRef.current?.click()}>
      {label}
    </button>
  )

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-top">AGRÍCOLA</div>
          <div className="brand-line">
            <span>JUNÍN</span>
            <span>S.A.</span>
          </div>
        </div>
        <div className="topbar-title">
          <span className="topbar-name">Repuestos</span>
          {data && <span className="topbar-sub">Datos al {fmtFecha(data.generado).split(' ')[0]}</span>}
        </div>
      </header>

      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={importar}
      />

      {cargando ? null : !data ? (
        <main className="vacio">
          <h1>Sin datos todavía</h1>
          <p>
            Importá el archivo <b>repuestos.json</b> exportado desde la app de escritorio. Podés
            elegirlo desde Archivos, iCloud o Drive.
          </p>
          {importBtn('Importar repuestos.json', 'btn-primary')}
          {error && <p className="error">{error}</p>}
        </main>
      ) : (
        <main>
          <div className="buscador">
            <div className="search-wrap">
              <input
                className="search"
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="Buscar código, descripción o casillero…"
                value={q}
                onChange={(e) => setQ(e.target.value.toUpperCase())}
              />
              {q && (
                <button className="search-clear" onClick={() => setQ('')} aria-label="Borrar">
                  ✕
                </button>
              )}
            </div>
            <div className="chips">
              {MODOS.map((m) => (
                <button
                  key={m.id}
                  className={`chip${modo === m.id ? ' on' : ''}`}
                  onClick={() => setModo(m.id)}
                >
                  {m.label}
                </button>
              ))}
              <button className="chip chip-update" onClick={() => fileRef.current?.click()}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-3-6.7" />
                  <polyline points="21 3 21 9 15 9" />
                </svg>
                Actualizar
              </button>
            </div>
          </div>

          {error && <p className="error">{error}</p>}
          {aviso && <p className="aviso">{aviso}</p>}

          {listaAjustes.length > 0 && (
            <button className={`pendientes${sinExportar ? '' : ' listos'}`} onClick={() => setVerAjustes(true)}>
              <span>
                {sinExportar
                  ? `${sinExportar} ajuste${sinExportar > 1 ? 's' : ''} de stock sin exportar`
                  : `${listaAjustes.length} ajuste${listaAjustes.length > 1 ? 's' : ''} exportado${listaAjustes.length > 1 ? 's' : ''}`}
              </span>
              <span className="pendientes-ver">Ver ›</span>
            </button>
          )}

          <div className="meta">
            {resultados.length.toLocaleString('es-AR')} de {indexado.length.toLocaleString('es-AR')}{' '}
            · datos del {fmtFecha(data.generado)}
          </div>

          <ul className="lista">
            {resultados.slice(0, limite).map(({ it }) => {
              const aj = ajustes[it.c]
              const s = aj ? aj.n : it.s
              const bajo = it.m > 0 && s <= it.m
              return (
                <li key={it.c} className="card" onClick={() => setEditando(it)}>
                  <div className="info">
                    <div className="codigo">{it.c}</div>
                    <div className="desc">{it.d}</div>
                    <div className="sub">
                      <span className={`stock${bajo ? ' bajo' : ''}${aj ? ' ajustado' : ''}`}>
                        Stock {fmtNum(s)}
                        {aj && <span className="era"> (PC {fmtNum(aj.b)})</span>}
                      </span>
                      {it.p && <span className="prov">{it.p}</span>}
                    </div>
                  </div>
                  <div className="casillero">
                    <span className="casillero-label">Casillero</span>
                    <span className="casillero-num">{it.k || '—'}</span>
                  </div>
                </li>
              )
            })}
          </ul>

          {resultados.length === 0 && <div className="sin-res">Sin resultados</div>}

          {resultados.length > limite && (
            <button className="btn mas" onClick={() => setLimite((l) => l + PAGE)}>
              Mostrar más
            </button>
          )}
        </main>
      )}

      {editando && (
        <Editor
          it={editando}
          ajuste={ajustes[editando.c]}
          onSave={(n) => {
            ajustar(editando, n)
            setEditando(null)
          }}
          onDiscard={() => {
            descartar(editando.c)
            setEditando(null)
          }}
          onClose={() => setEditando(null)}
        />
      )}

      {verAjustes && (
        <PanelAjustes
          lista={listaAjustes}
          porCodigo={porCodigo}
          sinExportar={sinExportar}
          respaldo={respaldo}
          onExport={exportar}
          onBackup={respaldar}
          onDiscard={descartar}
          onOpen={(it) => {
            setVerAjustes(false)
            setEditando(it)
          }}
          onClose={() => setVerAjustes(false)}
        />
      )}
    </div>
  )
}

function Hoja({ onClose, children }) {
  return (
    <div className="overlay" onClick={onClose}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        {children}
      </div>
    </div>
  )
}

function Editor({ it, ajuste, onSave, onDiscard, onClose }) {
  const base = ajuste ? ajuste.b : it.s
  const [val, setVal] = useState(fmtNum(ajuste ? ajuste.n : it.s).replace(/\./g, ''))
  const n = parseNum(val)
  const valido = Number.isFinite(n) && n >= 0
  const dif = valido ? r2(n - base) : 0

  const sumar = (d) => {
    const actual = Number.isFinite(n) ? n : base
    setVal(fmtNum(Math.max(0, r2(actual + d))).replace(/\./g, ''))
  }

  return (
    <Hoja onClose={onClose}>
      <div className="hoja-head">
        <div className="info">
          <div className="codigo">{it.c}</div>
          <div className="desc">{it.d}</div>
        </div>
        <div className="casillero">
          <span className="casillero-label">Casillero</span>
          <span className="casillero-num">{it.k || '—'}</span>
        </div>
      </div>

      <div className="hoja-label">Stock en el depósito</div>
      <div className="stepper">
        <button className="step" onClick={() => sumar(-1)} aria-label="Restar 1">−</button>
        <input
          className="stock-input"
          type="text"
          inputMode="decimal"
          enterKeyHint="done"
          autoComplete="off"
          value={val}
          onChange={(e) => setVal(e.target.value.replace(/[^\d.,]/g, ''))}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => e.key === 'Enter' && valido && onSave(r2(n))}
        />
        <button className="step" onClick={() => sumar(1)} aria-label="Sumar 1">+</button>
      </div>
      <div className="hoja-nota">
        Según la PC: <b>{fmtNum(base)}</b>
        {valido && dif !== 0 && <span className={`dif ${dif < 0 ? 'neg' : 'pos'}`}>{fmtDif(dif)}</span>}
        {!valido && <span className="dif neg">Número inválido</span>}
      </div>

      <div className="hoja-acciones">
        {ajuste && (
          <button className="btn btn-link" onClick={onDiscard}>
            Descartar ajuste
          </button>
        )}
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn btn-primary" disabled={!valido} onClick={() => onSave(r2(n))}>
          Guardar
        </button>
      </div>
    </Hoja>
  )
}

function PanelAjustes({ lista, porCodigo, sinExportar, respaldo, onExport, onBackup, onDiscard, onOpen, onClose }) {
  // el respaldo quedó viejo si hay ajustes posteriores
  const viejo = !respaldo || lista.some(([, a]) => a.t > respaldo)
  return (
    <Hoja onClose={onClose}>
      <div className="panel-head">
        <h2>Ajustes de stock</h2>
        <button className="search-clear panel-close" onClick={onClose} aria-label="Cerrar">
          ✕
        </button>
      </div>
      <p className="hoja-nota panel-ayuda">
        Exportá el archivo y aplicalo en la PC con <b>aplicar_ajustes.py</b>. Los ajustes exportados se
        borran solos la próxima vez que importes repuestos.json.
      </p>
      {lista.length === 0 ? (
        <div className="sin-res">No hay ajustes</div>
      ) : (
        <ul className="lista panel-lista">
          {lista.map(([c, a]) => {
            const it = porCodigo.get(c)
            const dif = r2(a.n - a.b)
            return (
              <li key={c} className={`card${a.e ? ' exportado' : ''}`} onClick={() => it && onOpen(it)}>
                <div className="info">
                  <div className="codigo">
                    {c} {a.e && <span className="tag">exportado</span>}
                  </div>
                  <div className="desc">{it?.d ?? '(ya no está en el inventario)'}</div>
                  <div className="sub">
                    <span>
                      {fmtNum(a.b)} → <b>{fmtNum(a.n)}</b>{' '}
                      <span className={`dif ${dif < 0 ? 'neg' : 'pos'}`}>{fmtDif(dif)}</span>
                    </span>
                    <span>{fmtFecha(a.t)}</span>
                  </div>
                </div>
                <button
                  className="quitar"
                  onClick={(e) => {
                    e.stopPropagation()
                    onDiscard(c)
                  }}
                  aria-label="Descartar"
                >
                  ✕
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {lista.length > 0 && (
        <button className="btn btn-primary btn-block" onClick={onExport}>
          {sinExportar ? `Exportar ${sinExportar} ajuste${sinExportar > 1 ? 's' : ''}` : 'Volver a exportar'}
        </button>
      )}
      <div className="respaldo">
        <div className="respaldo-txt">
          <b>Respaldo completo</b>
          <span className={viejo && lista.length ? 'respaldo-viejo' : ''}>
            {respaldo ? `Último: ${fmtFecha(respaldo)}` : 'Nunca se hizo'}
            {respaldo && viejo && lista.length > 0 && ' · hay cambios después'}
          </span>
          <span>Guardalo en Drive. Se restaura con el botón Actualizar.</span>
        </div>
        <button className="btn" onClick={onBackup}>
          Respaldar
        </button>
      </div>
    </Hoja>
  )
}
