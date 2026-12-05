/**
 * Saved hotels. Visitors keep them in this browser; signed-in guests keep them on their account
 * (Edge Function with Supabase, a per-account key in demo mode). When a visitor signs in, the
 * browser's list is merged into the account and cleared here.
 */
import { useSyncExternalStore } from 'react'
import { customerAuth } from './auth'
import { fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'
import { toast } from './toast'

const GUEST_KEY = 'roomsville:wishlist:guest'
const accountKey = (userId: string) => `roomsville:wishlist:${userId}`

interface State { ids: string[]; ready: boolean; owner: string | null }
let state: State = { ids: [], ready: false, owner: null }
const listeners = new Set<() => void>()
const set = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach((l) => l()) }

function read(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}
function write(key: string, ids: string[]) {
  try { localStorage.setItem(key, JSON.stringify(ids)) } catch { /* storage full or blocked */ }
}

async function token() {
  const t = await customerAuth.token()
  if (!t) throw new Error('Your session has expired. Sign in again to change your wishlist.')
  return t
}

/** Load the list for whoever is signed in now, merging the browser's list into a fresh account. */
async function sync() {
  const user = customerAuth.user
  if (!user) return set({ ids: read(GUEST_KEY), ready: true, owner: null })
  if (state.owner === user.id && state.ready) return

  const pending = read(GUEST_KEY)
  try {
    let ids: string[]
    if (isSupabaseConfigured) {
      const res = pending.length
        ? await fetchAPI<{ merged: number; items: { id: string }[] }>('/me/wishlist/merge', { method: 'POST', body: { hotelIds: pending }, token: await token() })
        : await fetchAPI<{ items: { id: string }[] }>('/me/wishlist', { token: await token() })
      ids = res.items.map((h) => h.id)
    } else {
      ids = [...new Set([...pending, ...read(accountKey(user.id))])]
      write(accountKey(user.id), ids)
    }
    if (pending.length) {
      write(GUEST_KEY, [])
      toast.success(`Saved ${pending.length} hotel${pending.length === 1 ? '' : 's'} to your account`, { description: isSupabaseConfigured ? 'Your wishlist now follows you to any device you sign in on.' : 'Demo mode keeps it in this browser.' })
    }
    set({ ids, ready: true, owner: user.id })
  } catch (err) {
    // Keep the browser's list so nothing is lost; try again on the next sign-in or reload.
    set({ ids: pending, ready: true, owner: null })
    toast.fromError(err, 'Could not load your wishlist')
  }
}

let started = false
function start() {
  if (started) return
  started = true
  let last: string | null | undefined
  const onAuth = () => {
    const id = customerAuth.user?.id ?? null
    if (id === last) return
    last = id
    void sync()
  }
  customerAuth.subscribe(onAuth)
  void customerAuth.ready().then(onAuth)
}

async function toggle(hotelId: string, hotelName?: string) {
  start()
  const user = customerAuth.user
  const had = state.ids.includes(hotelId)
  const next = had ? state.ids.filter((id) => id !== hotelId) : [hotelId, ...state.ids]
  const before = state.ids
  set({ ids: next })
  try {
    if (!user) write(GUEST_KEY, next)
    else if (!isSupabaseConfigured) write(accountKey(user.id), next)
    else await fetchAPI(`/me/wishlist/${hotelId}`, { method: had ? 'DELETE' : 'PUT', token: await token() })
    const name = hotelName ?? 'Hotel'
    if (had) toast.info(`${name} removed from your wishlist`)
    else toast.success(`${name} saved`, { description: user ? 'Find it under Wishlist.' : 'Saved in this browser. Sign in to keep it on your account.' })
  } catch (err) {
    set({ ids: before })
    toast.fromError(err, 'Could not update your wishlist')
  }
}

export const wishlist = {
  toggle,
  has: (id: string) => state.ids.includes(id),
  subscribe(l: () => void) { start(); listeners.add(l); return () => { listeners.delete(l) } },
  snapshot: () => state,
}

export function useWishlist() {
  const s = useSyncExternalStore(wishlist.subscribe, wishlist.snapshot)
  return { ids: s.ids, ready: s.ready, has: (id: string) => s.ids.includes(id), toggle }
}
