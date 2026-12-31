import { useState, type FormEvent, type ReactNode } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { ListChecks, Lock, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import { Button, Card, ConfirmModal, ErrorNote, Field, Input, Modal, Select, Switch } from '../../components/ui'
import {
  amenitiesQuery, lookupsQuery, useCreateAmenity, useCreateLookupItem, useDeleteAmenity, useDeleteLookupItem, useUpdateAmenity,
  useUpdateLookupItem,
} from '../../lib/content-queries'
import { useStaffAuth } from '../../lib/auth'
import { toast } from '../../lib/toast'
import type { Amenity, LookupItem } from '../../lib/types'
import { cn } from '../../lib/utils'

/** Reference data shared by every hotel: lookup lists (bed types, views, policies…) and amenities. */
export function LookupsPage() {
  const { data: lists } = useSuspenseQuery(lookupsQuery())
  const { user } = useStaffAuth()
  const canEdit = user?.role === 'main_admin'
  const [active, setActive] = useState(lists[0]?.code ?? 'amenities')

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-strong sm:text-3xl">Reference data</h1>
        <p className="mt-1 text-sm text-muted">
          The lists every property picks from. {canEdit ? 'Inactive items stay on old records but are hidden from new choices.' : 'Only the main admin can change these lists.'}
        </p>
      </header>
      <div className="flex flex-wrap gap-2" role="tablist">
        {lists.map((l) => (
          <Tab key={l.code} active={active === l.code} onClick={() => setActive(l.code)}>
            {l.name} <span className="opacity-70">{l.items.length}</span>
          </Tab>
        ))}
        <Tab active={active === 'amenities'} onClick={() => setActive('amenities')}><Sparkles className="size-4" /> Amenities</Tab>
      </div>
      {active === 'amenities' ? <AmenitiesCard canEdit={canEdit} /> : <LookupListCard code={active} canEdit={canEdit} />}
    </div>
  )
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick}
      className={cn('inline-flex items-center gap-1.5 rounded-2xl border px-4 py-2 text-sm font-medium transition',
        active ? 'border-primary bg-primary text-white' : 'border-border bg-surface text-muted hover:border-border-strong hover:text-strong')}>
      {children}
    </button>
  )
}

function LookupListCard({ code, canEdit }: { code: string; canEdit: boolean }) {
  const { data: lists } = useSuspenseQuery(lookupsQuery())
  const list = lists.find((l) => l.code === code)
  const create = useCreateLookupItem()
  const update = useUpdateLookupItem()
  const remove = useDeleteLookupItem()
  const [label, setLabel] = useState('')
  const [editing, setEditing] = useState<LookupItem | null>(null)
  const [deleting, setDeleting] = useState<LookupItem | null>(null)
  if (!list) return null

  function add(e: FormEvent) {
    e.preventDefault()
    create.mutate({ list: code, input: { label: label.trim() } }, {
      onSuccess: (item) => { toast.success(`Added "${(item as LookupItem).label}"`); setLabel('') },
    })
  }

  return (
    <Card className="p-6">
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><ListChecks className="size-5 text-primary" /> {list.name}</h2>
        {list.isSystem && <span className="inline-flex items-center gap-1 text-xs text-subtle"><Lock className="size-3" /> built-in list</span>}
      </div>
      <ul className="divide-y divide-border">
        {[...list.items].sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label)).map((item) => (
          <li key={item.id} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className={cn('text-sm font-medium', item.isActive ? 'text-text' : 'text-subtle line-through')}>{item.label}</p>
              <p className="text-xs text-subtle">{item.code}</p>
            </div>
            {canEdit && (
              <>
                <Switch label={`Use ${item.label}`} hideLabel checked={item.isActive} disabled={update.isPending}
                  onChange={(on) => update.mutate({ id: item.id, patch: { isActive: on } }, { onError: (err) => toast.fromError(err) })} />
                <Button size="sm" variant="ghost" aria-label={`Rename ${item.label}`} onClick={() => setEditing(item)}><Pencil className="size-4" /></Button>
                <Button size="sm" variant="ghost" aria-label={`Delete ${item.label}`} onClick={() => setDeleting(item)}><Trash2 className="size-4 text-danger" /></Button>
              </>
            )}
          </li>
        ))}
        {list.items.length === 0 && <li className="py-6 text-center text-sm text-muted">This list is empty.</li>}
      </ul>
      {canEdit && (
        <form onSubmit={add} className="mt-5 flex gap-2">
          <Input required maxLength={120} aria-label={`New item for ${list.name.toLowerCase()}`} placeholder={`New item for ${list.name.toLowerCase()}`} value={label} onChange={(e) => { create.reset(); setLabel(e.target.value) }} />
          <Button type="submit" loading={create.isPending}><Plus className="size-4" /> Add</Button>
        </form>
      )}
      {create.error && <div className="mt-3"><ErrorNote>{create.error.message}</ErrorNote></div>}
      {editing && <RenameModal item={editing} onClose={() => setEditing(null)} />}
      <ConfirmModal open={!!deleting} title={`Delete "${deleting?.label ?? ''}"?`} loading={remove.isPending}
        message="Properties can no longer choose it. To keep it on existing records, switch it off instead."
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, {
          onSuccess: () => { toast.success(`Deleted "${deleting.label}"`); setDeleting(null) },
          onError: (err) => { toast.fromError(err); setDeleting(null) },
        })} />
    </Card>
  )
}

function RenameModal({ item, onClose }: { item: LookupItem; onClose: () => void }) {
  const update = useUpdateLookupItem()
  const [label, setLabel] = useState(item.label)
  const [sortOrder, setSortOrder] = useState(String(item.sortOrder))
  return (
    <Modal open onClose={onClose} title="Edit item">
      <form className="space-y-4" onSubmit={(e) => {
        e.preventDefault()
        update.mutate({ id: item.id, patch: { label: label.trim(), sortOrder: Number(sortOrder) } }, { onSuccess: () => { toast.success('Item saved'); onClose() } })
      }}>
        <Field label="Label"><Input required maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        <Field label="Position" hint="Lower numbers come first."><Input type="number" min={0} max={999} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} /></Field>
        {update.error && <ErrorNote>{update.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={update.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  )
}

const SCOPE_LABEL: Record<Amenity['scope'], string> = { hotel: 'Property', room: 'Room', both: 'Property and room' }

function AmenitiesCard({ canEdit }: { canEdit: boolean }) {
  const { data: amenities } = useSuspenseQuery(amenitiesQuery())
  const remove = useDeleteAmenity()
  const [editing, setEditing] = useState<Amenity | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Amenity | null>(null)

  return (
    <Card className="p-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><Sparkles className="size-5 text-primary" /> Amenities</h2>
        {canEdit && <Button size="sm" onClick={() => setEditing('new')}><Plus className="size-4" /> Add amenity</Button>}
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {amenities.map((a) => (
          <li key={a.id} className="flex items-center gap-3 rounded-2xl border border-border px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-text">{a.name}</p>
              <p className="text-xs text-subtle">{SCOPE_LABEL[a.scope]} · icon “{a.icon}”</p>
            </div>
            {canEdit && (
              <>
                <Button size="sm" variant="ghost" aria-label={`Edit ${a.name}`} onClick={() => setEditing(a)}><Pencil className="size-4" /></Button>
                <Button size="sm" variant="ghost" aria-label={`Delete ${a.name}`} onClick={() => setDeleting(a)}><Trash2 className="size-4 text-danger" /></Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {editing && <AmenityModal amenity={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmModal open={!!deleting} title={`Delete ${deleting?.name ?? 'amenity'}?`} loading={remove.isPending}
        message="It is also removed from every property and room type that lists it."
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, {
          onSuccess: () => { toast.success(`${deleting.name} deleted`); setDeleting(null) },
          onError: (err) => { toast.fromError(err); setDeleting(null) },
        })} />
    </Card>
  )
}

function AmenityModal({ amenity, onClose }: { amenity: Amenity | null; onClose: () => void }) {
  const create = useCreateAmenity()
  const update = useUpdateAmenity()
  const m = amenity ? update : create
  const [f, setF] = useState({ name: amenity?.name ?? '', icon: amenity?.icon ?? 'sparkles', scope: amenity?.scope ?? ('both' as Amenity['scope']) })

  function save(e: FormEvent) {
    e.preventDefault()
    const input = { name: f.name.trim(), icon: f.icon.trim() || 'sparkles', scope: f.scope }
    const done = () => { toast.success(amenity ? 'Amenity saved' : `${input.name} added`); onClose() }
    if (amenity) update.mutate({ id: amenity.id, patch: input }, { onSuccess: done })
    else create.mutate(input, { onSuccess: done })
  }

  return (
    <Modal open onClose={onClose} title={amenity ? `Edit ${amenity.name}` : 'Add an amenity'}>
      <form onSubmit={save} className="space-y-4">
        <Field label="Name"><Input required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Icon" hint="A lucide icon name, e.g. wifi, waves, car."><Input maxLength={40} value={f.icon} onChange={(e) => setF({ ...f, icon: e.target.value })} /></Field>
          <Field label="Applies to">
            <Select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value as Amenity['scope'] })}>
              {Object.entries(SCOPE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
        </div>
        {m.error && <ErrorNote>{m.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={m.isPending}>{amenity ? 'Save' : 'Add amenity'}</Button>
        </div>
      </form>
    </Modal>
  )
}
