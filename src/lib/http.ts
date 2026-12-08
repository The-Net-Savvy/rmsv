import { anonKey, functionsUrl } from './supabase'

/** An error from the Roomsville API, carrying the HTTP status (0 = the request never got an answer). */
export class ApiRequestError extends Error {
  constructor(public status: number, message: string) {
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
  signal?: AbortSignal
  /** Give up after this long (status 0, "took too long"), for reads that have a fallback to show instead. */
  timeoutMs?: number
}

/** Call the `server` Edge Function. Responses are already camelCase (the server converts). */
export async function fetchAPI<T>(path: string, { method = 'GET', body, form, token, signal: callerSignal, timeoutMs }: FetchOptions = {}): Promise<T> {
  const timer = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined
  const signal = timer && callerSignal ? AbortSignal.any([callerSignal, timer]) : timer ?? callerSignal
  if (!functionsUrl) {
    throw new ApiRequestError(0, 'The Roomsville API is not configured (VITE_SUPABASE_URL is missing), so the app runs in demo mode.')
  }
  let res: Response
  try {
    res = await fetch(`${functionsUrl}${path}`, {
      method,
      headers: { ...authHeaders(token), ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}) },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal,
    })
  } catch (err) {
    if (timer?.aborted) throw new ApiRequestError(0, `The Roomsville API at ${new URL(functionsUrl).host} took too long to answer.`)
    if ((err as Error).name === 'AbortError') throw err
    throw new ApiRequestError(0, `Can't reach the Roomsville API at ${new URL(functionsUrl).host}. Check your connection, or that the Edge Function is running.`)
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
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
