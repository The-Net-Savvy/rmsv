import { useState } from 'react'
import { ExternalLink, Map, MapPin } from 'lucide-react'

/**
 * Hotel location. The map (OpenStreetMap, no key needed) loads only when the guest asks for it,
 * so visiting a hotel page sends nothing to a map provider by default.
 */
export function MapLocation({ name, latitude, longitude, address }: { name: string; latitude: number | null; longitude: number | null; address: string }) {
  const [show, setShow] = useState(false)
  const lat = latitude != null ? Number(latitude) : null
  const lng = longitude != null ? Number(longitude) : null
  if (lat == null || lng == null) {
    return (
      <div className="flex items-center gap-3 rounded-[22px] bg-surface-2 p-4 text-sm text-muted">
        <MapPin className="size-5 text-primary" /> {address || 'Address on request'} · map position not set yet
      </div>
    )
  }
  const d = 0.008
  const embed = `https://www.openstreetmap.org/export/embed.html?bbox=${lng - d},${lat - d / 1.6},${lng + d},${lat + d / 1.6}&layer=mapnik&marker=${lat},${lng}`
  const google = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
  return (
    <div className="space-y-3">
      <p className="flex items-start gap-2 text-sm text-text"><MapPin className="mt-0.5 size-4 shrink-0 text-primary" /> {address}</p>
      {show ? (
        <iframe title={`Map showing ${name}`} src={embed} loading="lazy" referrerPolicy="no-referrer"
          className="aspect-[16/9] w-full rounded-[22px] border border-border" />
      ) : (
        <button type="button" onClick={() => setShow(true)}
          className="grid aspect-[16/9] w-full place-items-center rounded-[22px] border border-dashed border-border-strong bg-surface-2 text-sm font-semibold text-primary hover:bg-hover">
          <span className="flex flex-col items-center gap-2"><Map className="size-7" /> Show map (OpenStreetMap)</span>
        </button>
      )}
      <a href={google} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary">
        Open in Google Maps <ExternalLink className="size-3.5" />
      </a>
    </div>
  )
}

/**
 * A Google map of the hotel, shown straight away (the property site's Location page and home). Uses the
 * keyless embed: the map position when the hotel has one, else its address.
 */
export function GoogleMap({ name, latitude, longitude, address, className }: {
  name: string; latitude: number | null; longitude: number | null; address: string; className?: string
}) {
  const query = latitude != null && longitude != null ? `${Number(latitude)},${Number(longitude)}` : address || name
  if (!query) return null
  const src = `https://maps.google.com/maps?q=${encodeURIComponent(query)}&z=15&output=embed`
  return (
    <iframe title={`Map showing ${name}`} src={src} loading="lazy" referrerPolicy="no-referrer-when-downgrade"
      className={className ?? 'aspect-[16/10] w-full rounded-[22px] border border-border'} />
  )
}

/** Directions to the hotel in Google Maps (new tab). */
export function directionsUrl(latitude: number | null, longitude: number | null, address: string): string | null {
  if (latitude != null && longitude != null) return `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`
  return address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}` : null
}
