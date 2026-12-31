import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isSupabaseConfigured = Boolean(url && key)

/** Base URL of the `server` Edge Function (Hono app), e.g. http://127.0.0.1:54321/functions/v1/server */
export const functionsUrl = url ? `${url.replace(/\/$/, '')}/functions/v1/server` : null
export const supabaseUrl = url ?? null
export const anonKey = key ?? null

/**
 * Customers and staff sign in separately, so each audience gets its own client and its own
 * storage key. Signing in as staff in one tab never replaces a guest's session, and vice versa.
 * The customer client reads sessions from the URL (email links and OAuth land on /auth/callback),
 * except on staff pages; the staff client reads one only on /admin/accept-invite (staff invites).
 */
export const CUSTOMER_STORAGE_KEY = 'roomsville-auth-customer'
export const STAFF_STORAGE_KEY = 'roomsville-auth-staff'
/** Where staff invite emails land (the Edge Function's redirectTo). */
export const ACCEPT_INVITE_PATH = '/admin/accept-invite'

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url!, key!, { auth: {
    storageKey: CUSTOMER_STORAGE_KEY,
    // Only gates hash-token links (PKCE codes are detected separately, as before).
    detectSessionInUrl: (u, params) => !u.pathname.startsWith('/admin/') && Boolean(params.access_token || params.error || params.error_description || params.error_code),
  } })
  : null

export const supabaseStaff: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url!, key!, { auth: {
    storageKey: STAFF_STORAGE_KEY,
    detectSessionInUrl: (u, params) => u.pathname === ACCEPT_INVITE_PATH && Boolean(params.access_token || params.error || params.error_description || params.error_code),
  } })
  : null

/**
 * One-click demo accounts. In demo mode they are simulated; with Supabase they are the accounts the
 * `/seed` endpoint creates (local/test projects only, SEED_ENABLED=true). The buttons appear in dev
 * builds, or when VITE_DEMO_LOGIN=true. Never point these at production accounts.
 */
const envStr = (k: string) => (import.meta.env[k] as string | undefined)?.trim() || undefined
// The built-in demo passwords exist only in demo mode and dev builds (Stage 18.4): a production build
// against Supabase carries no admin password, and its demo buttons need VITE_DEMO_* values set on purpose.
// Written so Vite can fold it at build time: with VITE_SUPABASE_URL set, the passwords are not in the bundle at all.
// (Demo mode signs in without checking a password, so an empty one is fine there.)
const builtIn = import.meta.env.DEV || !import.meta.env.VITE_SUPABASE_URL
export const DEMO_GUEST = {
  email: envStr('VITE_DEMO_GUEST_EMAIL') ?? 'guest@roomsville.test',
  password: envStr('VITE_DEMO_GUEST_PASSWORD') ?? (builtIn ? 'roomsville-guest' : ''),
}
export const DEMO_STAFF = {
  email: envStr('VITE_DEMO_ADMIN_EMAIL') ?? 'admin@roomsville.test',
  password: envStr('VITE_DEMO_ADMIN_PASSWORD') ?? (builtIn ? 'roomsville-admin' : ''),
}
/** Demo mode's shortlet host: a sample organization on the Business plan (lib/content-api.ts holds its two properties). */
export const DEMO_HOST = {
  email: 'host@roomsville.test', name: 'Demo Host', hotelIds: ['h-haven', 'h-ikeja'],
  organization: { id: 'org-demo-stays', name: 'Haven Stays', subscription: 'active' as const, plan: 'business' as const, trialEndsAt: null, paidUntil: null },
}
export const showDemoLogin = builtIn || !isSupabaseConfigured || (envStr('VITE_DEMO_LOGIN') === 'true' && !!DEMO_STAFF.password && !!DEMO_GUEST.password)
