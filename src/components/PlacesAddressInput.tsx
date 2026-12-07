import { useEffect, useRef, useState } from 'react'
import { MapPin } from 'lucide-react'
import { Input } from './ui'
import { cn } from '../lib/utils'

/** Browser key for the Places API (New). Restrict it by HTTP referrer in Google Cloud. Empty = plain text input. */
const PLACES_KEY = (import.meta.env.VITE_GOOGLE_PLACES_KEY as string | undefined)?.trim() || ''
export const placesEnabled = !!PLACES_KEY

export interface PickedPlace {
  placeId: string
  formattedAddress: string
  latitude: number
  longitude: number
  city: string | null
  /** State / province / region (administrative_area_level_1). */
  state: string | null
  postalCode: string | null
  country: string | null
  /** Street address line (number + route) when Google has one. */
  address: string | null
}

interface Suggestion { placeId: string; text: string }
interface Component { longText: string; types: string[] }

const PLACES = 'https://places.googleapis.com/v1'

async function places<T>(path: string, init: RequestInit & { fieldMask?: string } = {}): Promise<T> {
  const res = await fetch(`${PLACES}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json', 'X-Goog-Api-Key': PLACES_KEY,
      ...(init.fieldMask ? { 'X-Goog-FieldMask': init.fieldMask } : {}),
    },
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`Google Places: ${data?.error?.message ?? `${res.status} ${res.statusText}`}`)
  return data as T
}

/**
 * Address field. With VITE_GOOGLE_PLACES_KEY it suggests addresses from Google Places and, on a pick,
 * reports the place id, formatted address and coordinates. Without a key it is a plain text input.
 */
export function PlacesAddressInput({ value, onChange, onPick, placeholder, id }: {
  value: string
  onChange: (text: string) => void
  onPick: (place: PickedPlace) => void
  placeholder?: string
  id?: string
}) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const session = useRef(crypto.randomUUID())
  const typed = useRef(false)

  useEffect(() => {
    if (!placesEnabled || !typed.current || value.trim().length < 3) { setSuggestions([]); return }
    const ctrl = new AbortController()
    const t = setTimeout(async () => {
      try {
        const data = await places<{ suggestions?: { placePrediction?: { placeId: string; text: { text: string } } }[] }>('/places:autocomplete', {
          method: 'POST', body: JSON.stringify({ input: value, sessionToken: session.current }), signal: ctrl.signal,
        })
        setSuggestions((data.suggestions ?? []).flatMap((s) => s.placePrediction ? [{ placeId: s.placePrediction.placeId, text: s.placePrediction.text.text }] : []))
        setError(null)
        setOpen(true)
      } catch (err) {
        if ((err as Error).name !== 'AbortError') setError((err as Error).message)
      }
    }, 250)
    return () => { clearTimeout(t); ctrl.abort() }
  }, [value])

  async function pick(s: Suggestion) {
    setOpen(false)
    typed.current = false
    try {
      const p = await places<{ id: string; formattedAddress: string; location: { latitude: number; longitude: number }; addressComponents?: Component[] }>(
        `/places/${encodeURIComponent(s.placeId)}?sessionToken=${session.current}`,
        { fieldMask: 'id,formattedAddress,location,addressComponents' },
      )
      session.current = crypto.randomUUID() // a session ends with the details call
      const part = (type: string) => p.addressComponents?.find((c) => c.types.includes(type))?.longText ?? null
      const street = [part('street_number'), part('route')].filter(Boolean).join(' ')
      onChange(street || p.formattedAddress)
      onPick({
        placeId: p.id, formattedAddress: p.formattedAddress, latitude: p.location.latitude, longitude: p.location.longitude,
        city: part('locality') ?? part('postal_town') ?? part('administrative_area_level_2'), state: part('administrative_area_level_1'),
        postalCode: part('postal_code'), country: part('country'), address: street || null,
      })
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <div className="relative">
      <MapPin aria-hidden className="pointer-events-none absolute left-3.5 top-3.5 size-4 text-subtle" />
      <Input
        id={id}
        value={value}
        placeholder={placeholder ?? (placesEnabled ? 'Start typing an address' : 'Street address')}
        autoComplete={placesEnabled ? 'off' : 'street-address'}
        className="pl-10"
        role={placesEnabled ? 'combobox' : undefined}
        aria-expanded={placesEnabled ? open && suggestions.length > 0 : undefined}
        onChange={(e) => { typed.current = true; onChange(e.target.value) }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onFocus={() => suggestions.length && setOpen(true)}
      />
      {open && suggestions.length > 0 && (
        <ul role="listbox" className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-2xl border border-border bg-surface shadow-soft">
          {suggestions.map((s) => (
            <li key={s.placeId}>
              <button type="button" role="option" aria-selected="false" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}
                className={cn('flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-text hover:bg-hover')}>
                <MapPin className="size-3.5 shrink-0 text-subtle" /> {s.text}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  )
}
