// Persistencia local en IndexedDB, store clave-valor:
//   'inventario' → JSON completo importado de la PC ({ generado, items })
//   'ajustes'    → { [codigo]: { b, n, t, e } } cambios de stock hechos en el celular
//                  b = stock de la PC al ajustar, n = stock nuevo, t = fecha, e = ya exportado
//   'respaldo'   → fecha del último respaldo completo exportado
const DB_NAME = 'repuestos'
const STORE = 'kv'

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function tx(mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode)
        const r = fn(t.objectStore(STORE))
        t.oncomplete = () => resolve(r.result)
        t.onerror = () => reject(t.error)
      }),
  )
}

export const loadInventario = () => tx('readonly', (s) => s.get('inventario'))
export const saveInventario = (data) => tx('readwrite', (s) => s.put(data, 'inventario'))
export const loadAjustes = () => tx('readonly', (s) => s.get('ajustes')).then((a) => a ?? {})
export const saveAjustes = (a) => tx('readwrite', (s) => s.put(a, 'ajustes'))
export const loadRespaldo = () => tx('readonly', (s) => s.get('respaldo'))
export const saveRespaldo = (f) => tx('readwrite', (s) => s.put(f, 'respaldo'))

// Pide a iOS que no borre los datos (solo es efectivo con la app instalada).
export function pedirPersistencia() {
  navigator.storage?.persist?.().catch(() => {})
}
