import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isSupabaseConfigured = Boolean(url && key)

/** Base URL of the `server` Edge Function (Hono app), e.g. http://127.0.0.1:54321/functions/v1/server */
export const functionsUrl = url ? `${url.replace(/\/$/, '')}/functions/v1/server` : null
export const anonKey = key ?? null

export const supabase: SupabaseClient | null = isSupabaseConfigured ? createClient(url!, key!) : null

export const DEMO_EMAIL = (import.meta.env.VITE_DEMO_EMAIL as string | undefined) || 'demo@roomsville.app'
export const DEMO_PASSWORD = (import.meta.env.VITE_DEMO_PASSWORD as string | undefined) || 'roomsville-demo'
