import { BedDouble, Building2, House, KeyRound, type LucideIcon } from 'lucide-react'
import { PROPERTY_TYPES } from '../../lib/property-types'
import type { PropertyType } from '../../lib/types'
import { cn } from '../../lib/utils'

export const TYPE_ICON: Record<PropertyType, LucideIcon> = { hotel: Building2, shortlet: KeyRound, guest_house: House, hostel: BedDouble }

/** Hotel, shortlet, guest house or hostel: asked first at sign-up and when adding a property. */
export function PropertyTypePicker({ value, onChange, label = 'Property type', disabled }: {
  value: PropertyType; onChange: (t: PropertyType) => void; label?: string; disabled?: boolean
}) {
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1.5 text-sm font-medium text-text">{label}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {PROPERTY_TYPES.map((t) => {
          const Icon = TYPE_ICON[t.id]
          const on = value === t.id
          return (
            <label key={t.id} className={cn('flex cursor-pointer items-center gap-3 rounded-2xl border p-3 transition has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus',
              on ? 'border-primary bg-primary-tint ring-2 ring-primary/30' : 'border-border hover:border-border-strong', disabled && 'cursor-not-allowed opacity-60')}>
              <input type="radio" name="propertyType" value={t.id} checked={on} onChange={() => onChange(t.id)} className="sr-only" />
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', on ? 'bg-primary text-white' : 'bg-surface-2 text-muted')}><Icon className="size-4" /></span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-strong">{t.label}</span>
                <span className="block text-xs text-muted">{t.text}</span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
