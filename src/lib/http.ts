import { anonKey, functionsUrl } from './supabase'

/** An error from the Roomsville API, carrying the HTTP status (0 = the request never got an answer). */
export class ApiRequestError extends Error {
  constructor(public status: number, message: string, public timedOut = false) {
    super(message)
    this.name = 'ApiRequestError'
  }
}

/**
 * Headers for the Edge Function. The anon key always goes in `apikey`; `Authorization` carries the
 * signed-in user's token, or the anon key for anonymous calls (the gateway needs one or the other).
 */
export function authHeaders(token?: string | null): Record<string, string> {
  if (!anonKey) return {}
  return { apikey: anonKey, Authorization: `Bearer ${token || anonKey}` }
}

interface FetchOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  /** Multipart upload (photos). The browser sets the Content-Type with its boundary. */
  form?: FormData
  token?: string | null
  /** A POST that changes nothing (a search, a quote): it counts as a read when it times out. */
  readOnly?: boolean
  signal?: AbortSignal
  /** Give up after this long (status 0, "took too long"). Shorter for reads that have a fallback to show instead. */
  timeoutMs?: number
}

/**
 * Nothing waits for ever: reads get 20 s. Changes get 30 s, because the server itself may wait 15 s for Paystack or
 * Resend; photo uploads 2 minutes, for slow connections.
 */
const READ_TIMEOUT = 20_000
const WRITE_TIMEOUT = 30_000
const UPLOAD_TIMEOUT = 120_000

/** Call the `server` Edge Function. Responses are already camelCase (the server converts). */
export async function fetchAPI<T>(path: string, { method = 'GET', body, form, token, readOnly = method === 'GET', signal: callerSignal, timeoutMs }: FetchOptions = {}): Promise<T> {
  const timer = AbortSignal.timeout(timeoutMs ?? (form ? UPLOAD_TIMEOUT : readOnly ? READ_TIMEOUT : WRITE_TIMEOUT))
  const signal = callerSignal ? AbortSignal.any([callerSignal, timer]) : timer
  if (!functionsUrl) {
    throw new ApiRequestError(0, 'The Roomsville API is not configured (VITE_SUPABASE_URL is missing), so the app runs in demo mode.')
  }
  let res: Response
  let text = ''
  try {
    res = await fetch(`${functionsUrl}${path}`, {
      method,
      headers: { ...authHeaders(token), ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}) },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal,
    })
    if (res.status !== 204) text = await res.text() // the timer covers the body too
  } catch (err) {
    if (timer.aborted && !callerSignal?.aborted) {
      // A change that timed out may still have been made: say so, or people send it twice.
      throw new ApiRequestError(0, `The Roomsville API at ${new URL(functionsUrl).host} took too long to answer.${readOnly ? ' Try again.'
        : ' It may still have gone through: refresh the page before trying again.'}`, true)
    }
    if ((err as Error).name === 'AbortError') throw err
    throw new ApiRequestError(0, `Can't reach the Roomsville API at ${new URL(functionsUrl).host}. Check your connection, or that the Edge Function is running.`)
  }
  if (res.status === 204) return undefined as T
  let data: unknown = null
  try { data = text ? JSON.parse(text) : null } catch { /* not JSON */ }
  if (!res.ok) {
    const d = data as { error?: string; message?: string } | null
    // Our function always answers { error }; the gateway's own errors use { message }.
    const message = d?.error ?? (d?.message ? `API gateway: ${d.message}` : `The API answered ${res.status} ${res.statusText}`.trim())
    throw new ApiRequestError(res.status, message)
  }
  return data as T
}
