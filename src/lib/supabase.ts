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
 * Only the customer client reads sessions from the URL (email links and OAuth land on /auth/callback).
 */
export const CUSTOMER_STORAGE_KEY = 'roomsville-auth-customer'
export const STAFF_STORAGE_KEY = 'roomsville-auth-staff'

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url!, key!, { auth: { storageKey: CUSTOMER_STORAGE_KEY, detectSessionInUrl: true } })
  : null

export const supabaseStaff: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url!, key!, { auth: { storageKey: STAFF_STORAGE_KEY, detectSessionInUrl: false } })
  : null

/**
 * One-click demo accounts. In demo mode they are simulated; with Supabase they are the accounts the
 * `/seed` endpoint creates (local/test projects only, SEED_ENABLED=true). The buttons appear in dev
 * builds, or when VITE_DEMO_LOGIN=true. Never point these at production accounts.
 */
const envStr = (k: string) => (import.meta.env[k] as string | undefined)?.trim() || undefined
export const DEMO_GUEST = {
  email: envStr('VITE_DEMO_GUEST_EMAIL') ?? 'guest@roomsville.test',
  password: envStr('VITE_DEMO_GUEST_PASSWORD') ?? 'roomsville-guest',
}
export const DEMO_STAFF = {
  email: envStr('VITE_DEMO_ADMIN_EMAIL') ?? 'admin@roomsville.test',
  password: envStr('VITE_DEMO_ADMIN_PASSWORD') ?? 'roomsville-admin',
}
export const showDemoLogin = !isSupabaseConfigured || import.meta.env.DEV || envStr('VITE_DEMO_LOGIN') === 'true'
