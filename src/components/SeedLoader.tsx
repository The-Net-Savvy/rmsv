import { useEffect } from 'react'
import { anonKey, functionsUrl } from '../lib/supabase'

const FLAG = 'roomsville:seed-checked'

/**
 * On first mount per browser session, asks the server to make sure the default accounts
 * exist (POST /server/seed — idempotent). Does nothing in local demo mode or once the
 * check has run this session. Seeding is disabled server-side outside dev/test projects,
 * in which case the server answers 403 and we simply stop asking.
 */
export function SeedLoader() {
  useEffect(() => {
    if (!functionsUrl || !anonKey) return
    try {
      if (sessionStorage.getItem(FLAG)) return
    } catch { /* storage blocked: still try once per page load */ }

    const ctrl = new AbortController()
    fetch(`${functionsUrl}/seed`, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
      signal: ctrl.signal,
    })
      .then(async (res) => {
        if (res.ok || res.status === 403) {
          try { sessionStorage.setItem(FLAG, String(res.status)) } catch { /* ignore */ }
        }
        if (!res.ok && res.status !== 403) {
          const body = await res.json().catch(() => ({}))
          console.warn(`Seed check failed (${res.status}): ${body.error ?? res.statusText}`)
        }
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== 'AbortError') console.warn('Seed check could not reach the server:', err)
      })
    return () => ctrl.abort()
  }, [])
  return null
}
