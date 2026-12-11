import { useEffect, useState } from 'react'
import { checkSlug, slugShapeProblem, SLUG_MESSAGE, type SlugCheck } from './signup-api'

/**
 * A property address checked as it's typed: its shape at once, whether it's free after a short pause.
 * Used by owner sign-up (Stage 18.4) and "Add a property" (18.9). The server checks again on submit.
 */
export function useSlugCheck(slug: string) {
  const [state, setState] = useState<SlugCheck | 'checking' | null>(null)
  useEffect(() => {
    if (!slug) { setState(null); return }
    const shape = slugShapeProblem(slug)
    if (shape) { setState({ slug, available: false, reason: shape, message: SLUG_MESSAGE[shape] }); return }
    setState('checking')
    const ctl = new AbortController()
    const t = setTimeout(() => {
      checkSlug(slug, ctl.signal).then(setState).catch((err: Error) => {
        if (err.name !== 'AbortError') setState(null)
      })
    }, 350)
    return () => { clearTimeout(t); ctl.abort() }
  }, [slug])
  const ok = !!state && state !== 'checking' && state.available
  const bad = !!state && state !== 'checking' && !state.available
  return { state, ok, bad, message: bad ? (state as SlugCheck).message : null }
}
