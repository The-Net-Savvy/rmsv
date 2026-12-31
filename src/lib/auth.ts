/**
 * Authentication for two audiences that never share a session:
 *   • customer: guests on the public site (/login, /register, /account)
 *   • staff:    hotel staff in the dashboard (/admin/login → /dashboard)
 *
 * With Supabase each audience has its own client and storage key (see supabase.ts), and after
 * sign-in GET /me decides the role. In demo mode both are simulated in localStorage under separate keys.
 */
import { useSyncExternalStore } from 'react'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { keysToSnake } from './case'
import { ApiRequestError, fetchAPI } from './http'
import { DEMO_GUEST, DEMO_HOST, DEMO_STAFF, isSupabaseConfigured, supabase, supabaseStaff, supabaseUrl, anonKey } from './supabase'
import { theme } from './theme'
import { toast } from './toast'
import { hrefOn, site } from './tenant'
import {
  isStaffRole, type MeResponse, type Profile, type ProfilePatch, type RegisterInput, type Role, type SessionUser, type UserSettings,
} from './types'

/** A guest's saved theme follows them to any browser they sign in on (Stage 11). */
function applySavedTheme(profile: Profile | null | undefined) {
  const t = profile?.settings?.theme
  if (t) theme.choose(t)
}

export type Audience = 'customer' | 'staff'

interface SessionState {
  ready: boolean
  user: SessionUser | null
  accessToken: string | null
}

const nameFromEmail = (email: string) =>
  email.split('@')[0]!.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

export const digitCount = (s: string) => s.replace(/\D/g, '').length

/** Client-side checks that mirror the database (users_phone_digits) and the API. */
export function validateRegistration(input: RegisterInput): string | null {
  if (!input.fullName.trim()) return 'Enter your full name.'
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email.trim())) return 'Enter a valid email address.'
  if (input.password.length < 6) return 'Password must be at least 6 characters.'
  if (digitCount(input.phone) < 7) return 'Phone number needs at least 7 digits.'
  if (!input.addressLine.trim()) return 'Enter your street address.'
  if (!input.city.trim()) return 'Enter your city.'
  if (!input.country.trim()) return 'Enter your country.'
  return null
}

/** Supabase's auth messages, made specific to what happened. */
function authError(message: string, audience: Audience): Error {
  if (/invalid login credentials/i.test(message)) {
    return new Error(audience === 'staff'
      ? 'Wrong email or password for a staff account.'
      : 'Wrong email or password. If you registered recently, check your inbox for the confirmation email.')
  }
  if (/email not confirmed/i.test(message)) return new Error('Confirm your email first. The link is in the message we sent when you registered.')
  if (/already registered|already exists/i.test(message)) return new Error('An account with this email already exists. Sign in instead, or reset your password.')
  if (/rate limit|too many/i.test(message)) return new Error('Too many attempts. Wait a minute, then try again.')
  if (/failed to fetch|network/i.test(message)) return new Error("Can't reach the sign-in service. Check your connection and try again.")
  return new Error(message)
}

/* ------------------------------------------------------------------ demo (localStorage) */

interface LocalAccount {
  email: string
  passwordHash: string
  role: Role
  profile: Profile | null
}
const ACCOUNTS_KEY = 'roomsville:accounts'
const sessionKey = (a: Audience) => `roomsville:session:${a}`

const store = {
  get<T>(k: string): T | null {
    try { const raw = localStorage.getItem(k); return raw ? (JSON.parse(raw) as T) : null } catch { return null }
  },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* storage unavailable */ } },
  remove(k: string) { try { localStorage.removeItem(k) } catch { /* storage unavailable */ } },
}

async function hashPassword(email: string, password: string): Promise<string> {
  // Demo mode only: never a real credential store, but no plain-text passwords in localStorage either.
  const bytes = new TextEncoder().encode(`roomsville-demo:${email.toLowerCase()}:${password}`)
  if (!crypto.subtle) return btoa(String.fromCharCode(...bytes))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const accounts = {
  all: () => store.get<Record<string, LocalAccount>>(ACCOUNTS_KEY) ?? {},
  find: (email: string) => accounts.all()[email.toLowerCase()] ?? null,
  save(a: LocalAccount) { store.set(ACCOUNTS_KEY, { ...accounts.all(), [a.email.toLowerCase()]: a }) },
}

/** Keep a demo-mode profile change. The one-click demo guest has no stored account until its first change. */
function saveLocalProfile(email: string, profile: Profile) {
  accounts.save({ ...(accounts.find(email) ?? { email, passwordHash: '', role: 'user' as Role }), profile })
}

const DEMO_GUEST_PROFILE: Profile = {
  fullName: 'Demo Guest', email: DEMO_GUEST.email, phone: '+234 800 555 0100', addressLine: '18 Adeola Odeku Street',
  city: 'Lagos', state: 'Lagos', postalCode: '101241', country: 'Nigeria', tier: 'member',
}

function localUser(a: LocalAccount, isDemo: boolean): SessionUser {
  return {
    id: `local-${a.email.toLowerCase()}`,
    email: a.email,
    name: a.profile?.fullName || (isStaffRole(a.role) ? 'Demo Manager' : nameFromEmail(a.email)),
    role: a.role,
    profile: a.profile,
    hotelIds: null,
    isDemo,
  }
}

/* ------------------------------------------------------------------ one store per audience */

function createSessionStore(audience: Audience, sb: SupabaseClient | null) {
  let state: SessionState = { ready: false, user: null, accessToken: null }
  const listeners = new Set<() => void>()
  const set = (next: Partial<SessionState>) => {
    state = { ...state, ...next }
    listeners.forEach((l) => l())
  }
  let resolveReady!: () => void
  const readyPromise = new Promise<void>((r) => (resolveReady = r))

  // admin.<root> is the Roomsville team's own address: only super admins (main admins) sign in there. Hotel staff
  // are signed straight out (their session is never kept on that address) and the sign-in page sends them to
  // app.<root>, where they sign in again (sessions belong to one address and can't be carried over).
  const platformOnly = audience === 'staff' && site.kind === 'admin'
  const wrongAudience = (role: Role) => (audience === 'staff'
    ? !isStaffRole(role) || (platformOnly && role !== 'main_admin')
    : isStaffRole(role))
  const wrongAudienceMessage = platformOnly
    ? `This sign-in is for the Roomsville team only. Hotel staff sign in at ${hrefOn('app', '/admin/login').replace(/^https?:\/\//, '')}.`
    : audience === 'staff'
      ? 'This is a guest account. Staff sign in with a staff account; guests use the guest sign-in.'
      : 'This is a staff account. Use the staff sign-in to open the dashboard.'

  /** The wrong-audience refusal; `hotelStaffOnPlatform` marks hotel staff on admin.<root>, who are sent to app.<root>. */
  const audienceError = (role: Role) =>
    Object.assign(new Error(wrongAudienceMessage), { hotelStaffOnPlatform: platformOnly && isStaffRole(role) })

  /** Ask the API who this session belongs to. */
  async function loadUser(session: Session): Promise<SessionUser> {
    const me = await fetchAPI<MeResponse>('/me', { token: session.access_token })
    if (!me.role) throw new ApiRequestError(404, 'Your account has no profile yet. Try registering again, or contact support.')
    const meta = session.user.user_metadata ?? {}
    const profile = me.role === 'user' ? (me.profile as Profile) : null
    return {
      id: me.user.id,
      email: me.user.email ?? session.user.email ?? '',
      name: me.profile?.fullName || (meta.full_name as string | undefined) || nameFromEmail(session.user.email ?? 'guest'),
      role: me.role,
      profile,
      hotelIds: me.hotelIds,
      hotelRoles: me.hotelRoles ? Object.fromEntries(me.hotelRoles.map((h) => [h.hotelId, h.role])) : null,
      organizations: me.organizations ?? [],
      isDemo: [DEMO_GUEST.email, DEMO_STAFF.email].includes((session.user.email ?? '').toLowerCase()),
    }
  }

  /** Turn a Supabase session into a signed-in user, refusing the wrong audience. */
  let hydrating: { token: string; promise: Promise<SessionUser> } | null = null
  async function hydrate(session: Session): Promise<SessionUser> {
    if (hydrating?.token !== session.access_token) {
      hydrating = { token: session.access_token, promise: loadUser(session) }
    }
    const user = await hydrating.promise
    if (wrongAudience(user.role)) {
      await sb!.auth.signOut({ scope: 'local' })
      set({ user: null, accessToken: null })
      throw audienceError(user.role)
    }
    set({ user, accessToken: session.access_token })
    if (audience === 'customer' && hydratedFor !== user.id) { hydratedFor = user.id; applySavedTheme(user.profile) }
    return user
  }
  let hydratedFor: string | null = null

  function init() {
    if (sb) {
      sb.auth.getSession().then(async ({ data }) => {
        try {
          if (data.session) await hydrate(data.session)
        } catch (err) {
          // A stored session that no longer works: say why instead of silently showing a login page.
          set({ user: null, accessToken: null })
          if ((err as ApiRequestError).status === 401) await sb.auth.signOut({ scope: 'local' })
          // A hotel staff session left on admin.<root> from before: hydrate() has signed it out; nothing to announce.
          else if ((err as Error).message === wrongAudienceMessage && platformOnly) { /* signed out */ }
          else toast.error(`Couldn't restore your ${audience === 'staff' ? 'staff ' : ''}session: ${(err as Error).message}`)
        } finally {
          set({ ready: true })
          resolveReady()
        }
      })
      sb.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || !session) return set({ user: null, accessToken: null })
        if (event === 'TOKEN_REFRESHED') return set({ accessToken: session.access_token })
        // SIGNED_IN from an email link or OAuth redirect: load the profile. (USER_UPDATED needs nothing:
        // updateUser() already stores the saved profile, and a password change doesn't alter it.)
        // Deferred, because supabase-js must not be awaited inside this callback.
        // Skipped while login()/register() runs: they hydrate themselves and show their own errors.
        if (event === 'SIGNED_IN' && state.user?.id !== session.user.id) {
          setTimeout(() => {
            if (explicitSignIn) return
            hydrate(session).catch((err) => toast.fromError(err, 'Could not load your account'))
          }, 0)
        }
      })
    } else {
      store.remove('roomsville:session') // pre-Stage-4 single session
      const saved = store.get<SessionUser>(sessionKey(audience))
      set({ ready: true, user: saved && !wrongAudience(saved.role) ? saved : null })
      resolveReady()
    }
  }

  function localSignIn(a: LocalAccount, isDemo: boolean) {
    const user = localUser(a, isDemo)
    if (audience === 'customer') applySavedTheme(user.profile)
    store.set(sessionKey(audience), user)
    set({ user })
    return user
  }

  /** True while this tab is signing in on purpose (password or sign-up), so the listener stays quiet. */
  let explicitSignIn = false
  async function quietly<T>(fn: () => Promise<T>): Promise<T> {
    explicitSignIn = true
    try { return await fn() } finally { explicitSignIn = false }
  }

  async function passwordSignIn(email: string, password: string) {
    return quietly(async () => {
      const { data, error } = await sb!.auth.signInWithPassword({ email, password })
      if (error) throw authError(error.message, audience)
      try {
        return await hydrate(data.session)
      } catch (err) {
        // Signed in to Supabase but the profile could not be loaded: don't leave a half-open session behind.
        await sb!.auth.signOut({ scope: 'local' })
        set({ user: null, accessToken: null })
        throw err
      }
    })
  }

  const api = {
    audience,
    ready: () => readyPromise,
    get user() { return state.user },
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } },
    snapshot: () => state,

    /** A current access token for API calls (refreshed by supabase-js when needed). null in demo mode. */
    async token(): Promise<string | null> {
      if (!sb) return null
      const { data } = await sb.auth.getSession()
      return data.session?.access_token ?? null
    },

    /** Load the profile again (GET /me), e.g. after adding a property, so roles cover it. Demo sessions don't change. */
    async reload() {
      if (!sb) return state.user
      const { data } = await sb.auth.getSession()
      return data.session ? hydrate(data.session) : null
    },

    async login(email: string, password: string) {
      email = email.trim()
      if (sb) return passwordSignIn(email, password)
      if (password.length < 6) throw new Error('Password must be at least 6 characters.')
      const existing = accounts.find(email)
      if (existing) {
        if (existing.passwordHash !== await hashPassword(email, password)) throw authError('Invalid login credentials', audience)
        if (wrongAudience(existing.role)) throw audienceError(existing.role)
        return localSignIn(existing, false)
      }
      // Demo mode: any new email signs in. Staff get a manager account, guests a bare profile.
      const account: LocalAccount = {
        email, passwordHash: await hashPassword(email, password),
        role: audience === 'staff' ? 'main_admin' : 'user',
        profile: audience === 'staff' ? null : { fullName: nameFromEmail(email), email, phone: null, addressLine: null, city: null, state: null, postalCode: null, country: null, tier: 'member' },
      }
      accounts.save(account)
      return localSignIn(account, false)
    },

    /** The one-click demo account for this audience. */
    async loginDemo() {
      const demo = audience === 'staff' ? DEMO_STAFF : DEMO_GUEST
      if (sb) {
        try {
          return await passwordSignIn(demo.email, demo.password)
        } catch (err) {
          if (/wrong email or password/i.test((err as Error).message)) {
            throw new Error(`The demo ${audience === 'staff' ? 'staff' : 'guest'} account (${demo.email}) doesn't exist in this project. It is created by POST /seed when SEED_ENABLED=true (local and test projects only).`)
          }
          throw err
        }
      }
      return localSignIn({
        email: demo.email, passwordHash: '', role: audience === 'staff' ? 'main_admin' : 'user',
        profile: audience === 'staff' ? null : (accounts.find(demo.email)?.profile ?? DEMO_GUEST_PROFILE),
      }, true)
    },

    /** Demo mode only: a shortlet host, who sees their own units and nothing else. */
    async loginDemoHost() {
      if (sb) throw new Error('The demo host exists in demo mode only.')
      const user: SessionUser = {
        id: `local-${DEMO_HOST.email}`, email: DEMO_HOST.email, name: DEMO_HOST.name, role: 'hotel_admin', profile: null, isDemo: true,
        hotelIds: [...DEMO_HOST.hotelIds], hotelRoles: Object.fromEntries(DEMO_HOST.hotelIds.map((id) => [id, 'owner' as const])),
        organizations: [{ ...DEMO_HOST.organization, role: 'owner', locked: false, shortlet: true }],
      }
      store.set(sessionKey(audience), user)
      set({ user })
      return user
    },
    /** Demo mode: what GET /me would say after the demo host's organization changed. */
    demoChange(change: (u: SessionUser) => SessionUser) {
      if (sb || !state.user) return
      const user = change(state.user)
      store.set(sessionKey(audience), user)
      set({ user })
    },

    async logout() {
      if (sb) {
        const { error } = await sb.auth.signOut({ scope: 'local' })
        if (error) console.warn('Sign-out did not reach the server:', error.message) // the local session is cleared anyway
      }
      store.remove(sessionKey(audience))
      set({ user: null, accessToken: null })
    },

    /** For the customer-only actions below. */
    _internal: { sb, set, get state() { return state }, hydrate, localSignIn, quietly },
  }

  init()
  return api
}

const customerStore = createSessionStore('customer', supabase)
const staffStore = createSessionStore('staff', supabaseStaff)

/* ------------------------------------------------------------------ customer-only actions */

const origin = () => window.location.origin

// Object.assign keeps the store's live `user` getter (a spread would copy its current value).
export const customerAuth = Object.assign(customerStore, {
  async register(input: RegisterInput): Promise<{ needsConfirmation: boolean }> {
    const problem = validateRegistration(input)
    if (problem) throw new Error(problem)
    const email = input.email.trim()
    const profile: Profile = {
      fullName: input.fullName.trim(), phone: input.phone.trim(), addressLine: input.addressLine.trim(),
      city: input.city.trim(), state: input.state?.trim() || null, postalCode: input.postalCode?.trim() || null, country: input.country.trim(),
    }
    const sb = customerStore._internal.sb
    if (sb) {
      // The metadata is copied into public.users by the sign-up trigger (same transaction).
      return customerStore._internal.quietly(async () => {
        const { data, error } = await sb.auth.signUp({
          email, password: input.password,
          options: { data: keysToSnake(profile), emailRedirectTo: `${origin()}/auth/callback` },
        })
        if (error) throw authError(error.message, 'customer')
        // With "Confirm email" on, Supabase returns a user with no identities for an existing address.
        if (data.user && data.user.identities?.length === 0) throw authError('already registered', 'customer')
        if (!data.session) return { needsConfirmation: true }
        await customerStore._internal.hydrate(data.session)
        return { needsConfirmation: false }
      })
    }
    if (accounts.find(email)) throw authError('already registered', 'customer')
    const account: LocalAccount = { email, passwordHash: await hashPassword(email, input.password), role: 'user', profile: { ...profile, email, tier: 'member' } }
    accounts.save(account)
    customerStore._internal.localSignIn(account, false)
    return { needsConfirmation: false }
  },

  /** Google OAuth. Demo mode signs in a simulated Google user. */
  async loginWithGoogle() {
    const sb = customerStore._internal.sb
    if (!sb) {
      const email = 'google.demo@roomsville.test'
      const account: LocalAccount = accounts.find(email) ?? {
        email, passwordHash: '', role: 'user',
        profile: { fullName: 'Google Demo', email, phone: null, addressLine: null, city: null, state: null, postalCode: null, country: null, tier: 'member' },
      }
      accounts.save(account)
      toast.info('Demo mode: signed in with a simulated Google account.')
      return customerStore._internal.localSignIn(account, true)
    }
    // Check first, so a disabled provider is a clear message here instead of a raw JSON error page.
    const settings = await fetch(`${supabaseUrl}/auth/v1/settings`, { headers: { apikey: anonKey! } })
      .then((r) => r.json() as Promise<{ external?: Record<string, boolean> }>)
      .catch(() => { throw new Error("Can't reach the sign-in service. Check your connection and try again.") })
    if (!settings.external?.google) {
      throw new Error('Google sign-in is not enabled for this project yet (Supabase → Authentication → Providers → Google).')
    }
    const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${origin()}/auth/callback` } })
    if (error) throw authError(error.message, 'customer')
    return null // the browser is redirecting to Google
  },

  /** Sends a reset link. Demo mode "sends" it to the console and returns the link to show. */
  async forgotPassword(email: string): Promise<{ demoLink: string | null }> {
    email = email.trim()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.')
    const sb = customerStore._internal.sb
    if (sb) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: `${origin()}/auth/callback?next=/reset-password` })
      if (error) throw authError(error.message, 'customer')
      return { demoLink: null }
    }
    const link = `/reset-password?email=${encodeURIComponent(email)}`
    console.info(`[demo email] To: ${email}\nSubject: Reset your Roomsville password\nOpen ${origin()}${link} to choose a new password.`)
    return { demoLink: accounts.find(email) ? link : null }
  },

  /** Sets a new password: with Supabase for the recovery session from the email link; in demo mode for `email`. */
  async resetPassword(password: string, email?: string) {
    if (password.length < 6) throw new Error('Password must be at least 6 characters.')
    const sb = customerStore._internal.sb
    if (sb) {
      const { data } = await sb.auth.getSession()
      if (!data.session) throw new Error('This reset link has expired or was already used. Request a new one.')
      const { error } = await sb.auth.updateUser({ password })
      if (error) {
        if (/different from the old/i.test(error.message)) throw new Error('Choose a password different from your current one.')
        throw authError(error.message, 'customer')
      }
      return
    }
    const account = email ? accounts.find(email) : null
    if (!account) throw new Error('No demo account uses this email. Register first, or check the link.')
    accounts.save({ ...account, passwordHash: await hashPassword(account.email, password) })
  },

  /** Update the signed-in guest's profile (users row) and keep the auth metadata in step. */
  async updateUser(patch: ProfilePatch) {
    const { sb, state, set } = customerStore._internal
    const user = state.user
    if (!user) throw new Error('Your session has ended. Sign in again to update your profile.')
    if (patch.phone != null && patch.phone.trim() && digitCount(patch.phone) < 7) throw new Error('Phone number needs at least 7 digits.')
    if (patch.fullName !== undefined && !patch.fullName.trim()) throw new Error('Full name cannot be empty.')
    if (sb) {
      const token = await customerStore.token()
      if (!token) throw new Error('Your session has expired. Sign in again.')
      const { profile } = await fetchAPI<{ profile: Profile }>('/me', { method: 'PATCH', token, body: patch })
      set({ user: { ...user, profile, name: profile.fullName } })
      // Metadata is a convenience copy; the users row (saved above) is the source of truth.
      const { error } = await sb.auth.updateUser({ data: keysToSnake(patch) })
      if (error) console.warn('Profile saved, but auth metadata was not updated:', error.message)
      return profile
    }
    const clean = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, typeof v === 'string' ? v.trim() || null : v]))
    const profile = { ...(user.profile as Profile), ...clean } as Profile
    saveLocalProfile(user.email, profile)
    const next = { ...user, profile, name: profile.fullName }
    store.set(sessionKey('customer'), next)
    set({ user: next })
    return profile
  },

  /**
   * Stage 11: save settings and/or the default card on the account. Settings merge with what is saved;
   * a new theme applies at once. (Demo mode keeps the default card with the demo cards instead.)
   */
  async updateAccount(change: { settings?: UserSettings; defaultPaymentMethodId?: string | null }) {
    const { sb, state, set } = customerStore._internal
    const user = state.user
    if (!user?.profile) throw new Error('Your session has ended. Sign in again to change your settings.')
    let profile: Profile
    if (sb) {
      const token = await customerStore.token()
      if (!token) throw new Error('Your session has expired. Sign in again.')
      profile = (await fetchAPI<{ profile: Profile }>('/me', { method: 'PATCH', token, body: change })).profile
    } else {
      profile = { ...user.profile, settings: { ...user.profile.settings, ...change.settings } }
      saveLocalProfile(user.email, profile)
      store.set(sessionKey('customer'), { ...user, profile })
    }
    set({ user: { ...user, profile } })
    if (change.settings?.theme) theme.choose(change.settings.theme)
    return profile
  },

  /**
   * Stage 11: delete the guest's account. With Supabase the server checks the typed email and refuses while a stay
   * is upcoming; demo mode's checks run in account-api. Either way the session ends here.
   */
  async deleteAccount(confirmEmail: string) {
    const { sb, state } = customerStore._internal
    const user = state.user
    if (!user) throw new Error('Your session has ended. Sign in again to delete your account.')
    if (sb) {
      const token = await customerStore.token()
      if (!token) throw new Error('Your session has expired. Sign in again.')
      await fetchAPI('/me', { method: 'DELETE', token, body: { confirmEmail } })
    } else {
      const all = accounts.all()
      delete all[user.email.toLowerCase()]
      store.set(ACCOUNTS_KEY, all)
    }
    await customerStore.logout()
  },
})

export const staffAuth = staffStore

export const authMode = isSupabaseConfigured ? ('supabase' as const) : ('local' as const)

/* ------------------------------------------------------------------ hooks */

/** The guest's session and actions (public site). */
export function useAuth() {
  const s = useSyncExternalStore(customerStore.subscribe, customerStore.snapshot)
  const staff = useSyncExternalStore(staffStore.subscribe, staffStore.snapshot)
  return {
    ready: s.ready,
    user: s.user,
    isAuthenticated: !!s.user,
    /** True when a staff session exists in this browser (separate from the guest session). */
    isAdmin: !!staff.user,
    accessToken: s.accessToken,
    login: customerAuth.login,
    loginDemo: customerAuth.loginDemo,
    loginWithGoogle: customerAuth.loginWithGoogle,
    loginAsAdmin: staffAuth.login,
    register: customerAuth.register,
    forgotPassword: customerAuth.forgotPassword,
    resetPassword: customerAuth.resetPassword,
    logout: customerAuth.logout,
    updateUser: customerAuth.updateUser,
  }
}

/** The staff session (dashboard). */
export function useStaffAuth() {
  const s = useSyncExternalStore(staffStore.subscribe, staffStore.snapshot)
  return {
    ready: s.ready,
    user: s.user,
    isAuthenticated: !!s.user,
    isAdmin: !!s.user && isStaffRole(s.user.role),
    accessToken: s.accessToken,
    login: staffAuth.login,
    loginDemo: staffAuth.loginDemo,
    loginDemoHost: staffAuth.loginDemoHost,
    logout: staffAuth.logout,
  }
}
