import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Img } from '../ui'
import { cn } from '../../lib/utils'

/** Image carousel: arrows, dots, keyboard (←/→ when focused) and swipe. */
export function ImageSlider({
  images, alt, className, aspect = 'aspect-[16/10]', index: controlled, onIndexChange,
}: {
  images: string[]
  alt: string
  className?: string
  aspect?: string
  index?: number
  onIndexChange?: (i: number) => void
}) {
  const [own, setOwn] = useState(0)
  const index = controlled ?? own
  const n = images.length
  const go = (i: number) => {
    const next = (i + n) % n
    setOwn(next)
    onIndexChange?.(next)
  }
  const startX = useRef<number | null>(null)

  if (n === 0) return <div className={cn('rounded-3xl bg-surface-3', aspect, className)} />

  const arrow = 'absolute top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-black shadow-soft backdrop-blur transition hover:bg-white focus-visible:outline-2 focus-visible:outline-primary'

  return (
    <div
      role="region"
      aria-roledescription="carousel"
      aria-label={alt}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') go(index - 1)
        if (e.key === 'ArrowRight') go(index + 1)
      }}
      onPointerDown={(e) => { startX.current = e.clientX }}
      onPointerUp={(e) => {
        if (startX.current === null) return
        const dx = e.clientX - startX.current
        if (Math.abs(dx) > 40) go(index + (dx < 0 ? 1 : -1))
        startX.current = null
      }}
      className={cn('group relative overflow-hidden rounded-3xl bg-surface-3 outline-none focus-visible:ring-4 focus-visible:ring-focus', aspect, className)}
    >
      <div className="flex h-full transition-transform duration-500 ease-out" style={{ transform: `translateX(-${index * 100}%)` }}>
        {images.map((src, i) => (
          <div key={src + i} className="h-full w-full shrink-0" aria-hidden={i !== index}>
            <Img src={src} alt={`${alt} — photo ${i + 1} of ${n}`} className="pointer-events-none size-full select-none" />
          </div>
        ))}
      </div>

      {n > 1 && (
        <>
          <button type="button" onClick={() => go(index - 1)} aria-label="Previous photo" className={cn(arrow, 'left-3')}>
            <ChevronLeft className="size-5" />
          </button>
          <button type="button" onClick={() => go(index + 1)} aria-label="Next photo" className={cn(arrow, 'right-3')}>
            <ChevronRight className="size-5" />
          </button>
          <div className="absolute inset-x-0 bottom-3 flex justify-center gap-1.5">
            {images.map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => go(i)}
                aria-label={`Show photo ${i + 1}`}
                aria-current={i === index}
                className={cn('h-1.5 rounded-full transition-all', i === index ? 'w-6 bg-white' : 'w-1.5 bg-white/60 hover:bg-white/90')}
              />
            ))}
          </div>
          <span className="absolute right-3 top-3 rounded-full bg-black/50 px-2.5 py-1 text-xs font-medium text-white backdrop-blur">
            {index + 1} / {n}
          </span>
        </>
      )}
    </div>
  )
}
