import { useRef, useState } from 'react'
import { ImageUp, Link2, Trash2 } from 'lucide-react'
import { Button, Input } from '../../ui'
import { imageSrc } from '../../public/PageBlocks'
import { BRAND_IMAGE_MAX, BRAND_IMAGE_TYPES, cmsApi } from '../../../lib/cms-api'
import { toast } from '../../../lib/toast'

/**
 * An image for a page or post: uploaded to the brand-assets bucket (demo: kept in this browser) or an
 * https:// address. `value` is what is stored; `url` the server's display URL for it.
 */
export function ImageField({ label, value, url, folder, onChange }: {
  label: string
  value: string | null | undefined
  url?: string | null
  folder: 'pages' | 'blog'
  onChange: (value: string | null, url: string | null) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [typing, setTyping] = useState(false)
  const [address, setAddress] = useState('')
  const src = imageSrc(value, url)

  async function upload(file: File | undefined) {
    if (!file) return
    if (!BRAND_IMAGE_TYPES.includes(file.type)) return toast.error('Images must be JPEG, PNG, WebP or AVIF', { description: 'SVG is not accepted.' })
    if (file.size > BRAND_IMAGE_MAX) return toast.error(`This image is ${(file.size / 1048576).toFixed(1)} MB; the limit is 2 MB`)
    setBusy(true)
    try {
      const r = await cmsApi.uploadAsset(folder, file)
      onChange(r.path, r.url)
    } catch (err) {
      toast.fromError(err, 'Could not upload the image')
    } finally {
      setBusy(false)
    }
  }
  const applyAddress = () => {
    const a = address.trim()
    if (!/^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?\/\S*$/.test(a) || a.length > 2000) return toast.error('Use a full https:// image address')
    onChange(a, a)
    setTyping(false)
    setAddress('')
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-muted">{label}</p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="grid h-20 w-32 shrink-0 place-items-center overflow-hidden rounded-2xl border border-border bg-surface-2">
          {src ? <img src={src} alt="" className="size-full object-cover" /> : <span className="text-xs text-subtle">No image</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          <input ref={input} type="file" accept={BRAND_IMAGE_TYPES.join(',')} hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
          <Button type="button" size="sm" variant="outline" loading={busy} onClick={() => input.current?.click()}><ImageUp className="size-4" /> Upload</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setTyping((t) => !t)}><Link2 className="size-4" /> Use an address</Button>
          {value && <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null, null)}><Trash2 className="size-4" /> Remove</Button>}
        </div>
      </div>
      {typing && (
        <div className="flex gap-2">
          <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://images.example.com/photo.jpg" aria-label={`${label} address`}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyAddress() } }} />
          <Button type="button" size="sm" onClick={applyAddress}>Use</Button>
        </div>
      )}
    </div>
  )
}
