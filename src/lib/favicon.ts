/**
 * The browser tab's icon. A property's own site shows the hotel's logo (fitted into a square, since logos are
 * usually wide) or, without a logo, the first letter of its name in the brand colour; elsewhere Roomsville's.
 */
const DEFAULT_ICON = '/favicon.svg'

function iconLink(): HTMLLinkElement {
  let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'icon'
    document.head.appendChild(link)
  }
  return link
}

function setIcon(href: string, type?: string) {
  const link = iconLink()
  link.href = href
  if (type) link.type = type
  else link.removeAttribute('type')
}

/** The theme's primary colour as the browser resolved it (brand colours can change at runtime). */
function primaryColour(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() || 'currentColor'
}

function letterIcon(name: string): string {
  const letter = (name.trim()[0] ?? '?').toUpperCase().replace(/[<>&"']/g, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${primaryColour()}"/>` +
    `<text x="32" y="44" font-family="system-ui,sans-serif" font-size="36" font-weight="700" text-anchor="middle" fill="white">${letter}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** The logo drawn centred in a 64 × 64 square; the plain address if the image can't be drawn (no CORS). */
function squareLogo(url: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      try {
        const size = 64
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        const ctx = canvas.getContext('2d')!
        const scale = Math.min(size / img.naturalWidth, size / img.naturalHeight)
        const w = img.naturalWidth * scale, h = img.naturalHeight * scale
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h)
        resolve(canvas.toDataURL('image/png'))
      } catch { resolve(url) }
    }
    img.onerror = () => resolve(url)
    img.src = url
  })
}

/** Point the tab icon at this hotel (logo or letter); `null` puts Roomsville's back. */
export async function setSiteIcon(hotel: { name: string; logoUrl: string | null } | null) {
  if (!hotel?.name) return setIcon(DEFAULT_ICON, 'image/svg+xml')
  if (!hotel.logoUrl) return setIcon(letterIcon(hotel.name), 'image/svg+xml')
  setIcon(await squareLogo(hotel.logoUrl), 'image/png')
}
