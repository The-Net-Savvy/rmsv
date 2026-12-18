import { useEffect, useId, useState } from 'react'
import { Check, Code2, Copy } from 'lucide-react'
import { Button, Card, Field, Select } from '../ui'
import { ToneBadge } from '../shared'
import { originOf, site } from '../../lib/tenant'
import { toast } from '../../lib/toast'
import type { ContentHotelDetail } from '../../lib/types'

type ThemeChoice = 'auto' | 'light' | 'dark'

/**
 * Stage 18.13: the booking widget's embed code for one property, with a live preview. The code points at the
 * property's own address in SaaS mode (its site decides what the widget shows) and at this site otherwise.
 */
export function WidgetCard({ hotel }: { hotel: ContentHotelDetail }) {
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>('auto')
  const [sameTab, setSameTab] = useState(false)
  const [copied, setCopied] = useState(false)
  const frameId = 'preview-' + useId().replace(/[^a-z0-9]/gi, '')
  const [height, setHeight] = useState(440)

  const origin = originOf({ slug: hotel.slug }) || location.origin
  const live = hotel.isActive && (!hotel.setup || hotel.setup.status === 'active')
  const attrs = [
    `src="${origin}/widget.js"`,
    // A property address already names the property; a single site serves every hotel, so the widget must say which.
    site.root ? null : `data-hotel="${hotel.slug}"`,
    themeChoice !== 'auto' ? `data-theme="${themeChoice}"` : null,
    sameTab ? 'data-open="same"' : null,
    'async',
  ].filter(Boolean).join(' ')
  const code = `<div data-roomsville-booking></div>\n<script ${attrs}></script>`

  const params = new URLSearchParams({ frame: frameId })
  if (!site.root) params.set('hotel', hotel.slug)
  if (themeChoice !== 'auto') params.set('theme', themeChoice)
  const previewSrc = `${origin}/widget?${params}`

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; frame?: string; height?: number } | null
      if (e.origin !== origin || !d || d.type !== 'roomsville:resize' || d.frame !== frameId) return
      if (typeof d.height === 'number' && d.height > 0 && d.height < 4000) setHeight(Math.ceil(d.height))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [origin, frameId])

  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      toast.success('Embed code copied', { description: "Paste it into your website's HTML where the booking form should go." })
      setTimeout(() => setCopied(false), 2500)
    } catch {
      toast.error("Couldn't copy: select the code and copy it yourself.")
    }
  }

  return (
    <Card className="p-6">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-strong"><Code2 className="size-4 text-primary" /> Booking widget</h2>
        {!live && <ToneBadge tone="warning">Works once the property is live</ToneBadge>}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Put a booking form on your own website. Guests check dates and see your free rooms there; booking and payment
            open on your Roomsville booking site, so there's nothing to set up for payments or emails.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Colours">
              <Select value={themeChoice} onChange={(e) => setThemeChoice(e.target.value as ThemeChoice)}>
                <option value="auto">Follow the visitor's device</option>
                <option value="light">Always light</option>
                <option value="dark">Always dark</option>
              </Select>
            </Field>
            <Field label="Booking opens in">
              <Select value={sameTab ? 'same' : 'new'} onChange={(e) => setSameTab(e.target.value === 'same')}>
                <option value="new">A new tab</option>
                <option value="same">The same page</option>
              </Select>
            </Field>
          </div>
          <div>
            <label htmlFor={`code-${frameId}`} className="mb-1.5 block text-sm font-medium text-text">Embed code</label>
            <textarea id={`code-${frameId}`} readOnly value={code} rows={4} onFocus={(e) => e.currentTarget.select()}
              className="w-full resize-none rounded-2xl border border-border bg-surface-2 p-3 font-mono text-xs text-text focus:outline-none focus:ring-2 focus:ring-focus" />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-subtle">Paste it where the form should appear. Its buttons use your site's colour (Website → Colours).</p>
              <Button size="sm" variant={copied ? 'outline' : 'primary'} onClick={copy}>
                {copied ? <><Check className="size-4" /> Copied</> : <><Copy className="size-4" /> Copy code</>}
              </Button>
            </div>
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-text">Preview</p>
          <iframe key={previewSrc} src={previewSrc} title={`Booking widget preview for ${hotel.name}`}
            style={{ height }} className="block w-full rounded-3xl border-0 bg-transparent" />
        </div>
      </div>
    </Card>
  )
}
