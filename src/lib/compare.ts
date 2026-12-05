/** Room types picked for side-by-side comparison (up to 4), kept in this browser. */
import { useSyncExternalStore } from 'react'
import { toast } from './toast'

export const COMPARE_MAX = 4
const KEY = 'roomsville:compare'

function read(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, COMPARE_MAX) : []
  } catch { return [] }
}

let ids = read()
const listeners = new Set<() => void>()
function set(next: string[]) {
  ids = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* ignore */ }
  listeners.forEach((l) => l())
}

export const compare = {
  toggle(id: string, name = 'Room') {
    if (ids.includes(id)) {
      set(ids.filter((x) => x !== id))
      return
    }
    if (ids.length >= COMPARE_MAX) {
      toast.warning(`You can compare up to ${COMPARE_MAX} rooms`, { description: 'Remove one from the comparison first.' })
      return
    }
    set([...ids, id])
    toast.success(`${name} added to compare`, { description: `${ids.length} of ${COMPARE_MAX} picked.` })
  },
  remove(id: string) { set(ids.filter((x) => x !== id)) },
  clear() { set([]) },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } },
  snapshot: () => ids,
}

export function useCompare() {
  const list = useSyncExternalStore(compare.subscribe, compare.snapshot)
  return { ids: list, has: (id: string) => list.includes(id), toggle: compare.toggle, remove: compare.remove, clear: compare.clear }
}
