import { useSyncExternalStore } from 'react'
import { DEMO_EMAIL, DEMO_PASSWORD, isSupabaseConfigured, supabase } from './supabase'

export interface AuthUser {
  id: string
  email: string
  name: string
  isDemo: boolean
}
interface AuthState { ready: boolean; user: AuthUser | null }

let state: AuthState = { ready: false, user: null }
const listeners = new Set<() => void>()
const set = (next: Partial<AuthState>) => {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

const nameFromEmail = (email: string) =>
  email.split('@')[0]!.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

const SESSION_KEY = 'roomsville:session'

let resolveReady!: () => void
const readyPromise = new Promise<void>((r) => (resolveReady = r))

function init() {
  if (supabase) {
    const toUser = (u: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null | undefined): AuthUser | null =>
      u ? {
        id: u.id,
        email: u.email ?? '',
        name: (u.user_metadata?.full_name as string) || nameFromEmail(u.email ?? 'guest'),
        isDemo: u.email === DEMO_EMAIL,
      } : null
    supabase.auth.getSession().then(({ data }) => {
      set({ ready: true, user: toUser(data.session?.user) })
      resolveReady()
    })
    supabase.auth.onAuthStateChange((_e, session) => set({ user: toUser(session?.user) }))
  } else {
    try {
      const raw = localStorage.getItem(SESSION_KEY)
      set({ ready: true, user: raw ? (JSON.parse(raw) as AuthUser) : null })
    } catch {
      set({ ready: true, user: null })
    }
    resolveReady()
  }
}
init()

function localSignIn(email: string, isDemo: boolean) {
  const user: AuthUser = { id: `local-${email}`, email, name: isDemo ? 'Demo Manager' : nameFromEmail(email), isDemo }
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(user)) } catch { /* ignore */ }
  set({ user })
}

export const auth = {
  ready: () => readyPromise,
  get user() { return state.user },
  subscribe(l: () => void) {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  snapshot: () => state,

  async signIn(email: string, password: string) {
    if (!supabase) {
      if (password.length < 6) throw new Error('Password must be at least 6 characters.')
      return localSignIn(email, email === DEMO_EMAIL)
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw new Error(error.message)
  },

  async signUp(email: string, password: string, fullName: string) {
    if (!supabase) {
      if (password.length < 6) throw new Error('Password must be at least 6 characters.')
      localSignIn(email, false)
      set({ user: { ...state.user!, name: fullName || state.user!.name } })
      return { needsConfirmation: false }
    }
    const { data, error } = await supabase.auth.signUp({
      email, password, options: { data: { full_name: fullName } },
    })
    if (error) throw new Error(error.message)
    return { needsConfirmation: !data.session }
  },

  /** One-click demo login. In Supabase mode the demo account is created on first use. */
  async signInDemo() {
    if (!supabase) return localSignIn(DEMO_EMAIL, true)
    const first = await supabase.auth.signInWithPassword({ email: DEMO_EMAIL, password: DEMO_PASSWORD })
    if (!first.error) return
    const created = await supabase.auth.signUp({
      email: DEMO_EMAIL, password: DEMO_PASSWORD, options: { data: { full_name: 'Demo Manager' } },
    })
    if (created.error) throw new Error(created.error.message)
    if (!created.data.session)
      throw new Error('Demo account created but needs email confirmation. Disable "Confirm email" in Supabase Auth settings, or confirm the user in the dashboard.')
  },

  async signOut() {
    if (supabase) await supabase.auth.signOut()
    try { localStorage.removeItem(SESSION_KEY) } catch { /* ignore */ }
    set({ user: null })
  },

  mode: isSupabaseConfigured ? ('supabase' as const) : ('local' as const),
}

export function useAuth() {
  return useSyncExternalStore(auth.subscribe, auth.snapshot)
}
