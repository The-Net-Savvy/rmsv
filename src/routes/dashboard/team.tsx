import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mail, Pencil, Send, ShieldCheck, Trash2, UserPlus, UsersRound } from 'lucide-react'
import { BannerBar, BannerStats, PageBanner } from '../../components/PageBanner'
import { ToneBadge } from '../../components/shared'
import { Avatar, Button, Card, ConfirmModal, ErrorNote, Field, IconButton, Input, Modal, Select, Skeleton } from '../../components/ui'
import { hotelsQuery } from '../../lib/content-queries'
import { IMG } from '../../lib/seed'
import { ROLE_LABEL } from '../../lib/team-api'
import { teamQuery, useAddStaff, useRemoveStaff, useResendInvite, useUpdateStaff } from '../../lib/team-queries'
import { toast } from '../../lib/toast'
import type { StaffMember, StaffRole } from '../../lib/types'
import { cn, fmtDate } from '../../lib/utils'

export function TeamPage() {
  const { data, error, isPending } = useQuery(teamQuery())
  const { data: hotels = [] } = useQuery(hotelsQuery())
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<StaffMember | null>(null)
  const [removing, setRemoving] = useState<StaffMember | null>(null)
  const remove = useRemoveStaff()
  const resend = useResendInvite()
  const items = data?.items ?? []
  const hotelName = (id: string) => hotels.find((h) => h.id === id)?.name ?? 'A hotel'
  const canEdit = !!data?.canEdit

  return (
    <div>
      <PageBanner
        image={IMG.exterior}
        chip={data ? `${items.filter((s) => s.invitePending).length} invite${items.filter((s) => s.invitePending).length === 1 ? '' : 's'} waiting` : 'Loading the team'}
        eyebrow="Team"
        title="Who runs which"
        accent="hotel."
        subtitle="A main admin sees and changes everything. A hotel admin works only on their own hotels: the database enforces it, not just this page."
        aside={<BannerStats items={[
          { label: 'Staff', value: data ? items.length : '–' },
          { label: 'Main admins', value: data ? items.filter((s) => s.role === 'main_admin').length : '–' },
          { label: 'Hotel admins', value: data ? items.filter((s) => s.role === 'hotel_admin').length : '–' },
        ]} />}
        overlap
      />
      <BannerBar className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="px-3 text-sm text-muted">{canEdit ? 'Invite someone by email: they choose their own password.' : 'Only a main admin can change the team.'}</p>
        {canEdit && <Button onClick={() => setAdding(true)}><UserPlus className="size-4" /> Add staff</Button>}
      </BannerBar>

      <div className="mt-6 space-y-3">
        {error ? <ErrorNote>{error.message}</ErrorNote>
          : isPending ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)
          : items.length === 0 ? (
            <Card className="p-10 text-center"><UsersRound className="mx-auto size-9 text-primary" /><p className="mt-3 text-sm text-muted">Nobody here yet.</p></Card>
          ) : items.map((s) => (
            <Card key={s.id} className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
              <Avatar name={s.fullName || s.email} className="size-12 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold text-strong">{s.fullName || s.email}</p>
                  {s.isMe && <span className="rounded-md bg-surface-3 px-1.5 text-xs text-muted">You</span>}
                  <ToneBadge tone={s.role === 'main_admin' ? 'accent' : 'info'}>{ROLE_LABEL[s.role]}</ToneBadge>
                  {s.invitePending && <ToneBadge tone="warning">Invite sent</ToneBadge>}
                </div>
                <p className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-muted"><Mail className="size-3.5 shrink-0" />{s.email}</p>
                <p className="mt-1 text-xs text-subtle">
                  {s.role === 'main_admin' ? 'Every hotel' : s.hotelIds.map(hotelName).join(' · ') || 'No hotels you manage'}
                  {' · '}{s.invitePending ? `invited ${fmtDate(s.createdAt.slice(0, 10))}` : s.lastSignInAt ? `last signed in ${fmtDate(s.lastSignInAt.slice(0, 10))}` : 'never signed in'}
                </p>
              </div>
              {canEdit && (
                <div className="flex shrink-0 gap-1">
                  {s.invitePending && (
                    <IconButton aria-label={`Send the invite to ${s.email} again`} title="Send the invite again" disabled={resend.isPending}
                      onClick={() => resend.mutate(s.id, {
                        onSuccess: (r) => toast.success('Invite sent again', { description: r.email }),
                        onError: (e) => toast.fromError(e, 'Could not send the invite'),
                      })}><Send className="size-4" /></IconButton>
                  )}
                  <IconButton aria-label={`Edit ${s.fullName || s.email}`} onClick={() => setEditing(s)}><Pencil className="size-4" /></IconButton>
                  {!s.isMe && <IconButton aria-label={`Remove ${s.fullName || s.email}`} onClick={() => setRemoving(s)}><Trash2 className="size-4" /></IconButton>}
                </div>
              )}
            </Card>
          ))}
      </div>

      <StaffModal open={adding} onClose={() => setAdding(false)} hotels={hotels} />
      <StaffModal open={!!editing} member={editing} onClose={() => setEditing(null)} hotels={hotels} />
      <ConfirmModal
        open={!!removing}
        title={`Remove ${removing?.fullName || removing?.email}?`}
        message="They lose access to the dashboard straight away. Bookings and history they touched keep their name. You can add them back later."
        confirmLabel="Remove"
        loading={remove.isPending}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && remove.mutate(removing.id, {
          onSuccess: () => { toast.success(`${removing.fullName || removing.email} is off the team`); setRemoving(null) },
          onError: (e) => toast.fromError(e, 'Could not remove them'),
        })}
      />
    </div>
  )
}

function StaffModal({ open, onClose, member, hotels }: { open: boolean; onClose: () => void; member?: StaffMember | null; hotels: { id: string; name: string }[] }) {
  return (
    <Modal open={open} onClose={onClose} title={member ? `Edit ${member.fullName || member.email}` : 'Add staff'}>
      {open && <StaffForm key={member?.id ?? 'new'} member={member ?? null} hotels={hotels} onDone={onClose} />}
    </Modal>
  )
}

function StaffForm({ member, hotels, onDone }: { member: StaffMember | null; hotels: { id: string; name: string }[]; onDone: () => void }) {
  const [email, setEmail] = useState(member?.email ?? '')
  const [fullName, setFullName] = useState(member?.fullName ?? '')
  const [role, setRole] = useState<StaffRole>(member?.role ?? 'hotel_admin')
  const [hotelIds, setHotelIds] = useState<string[]>(member?.hotelIds ?? [])
  const add = useAddStaff()
  const update = useUpdateStaff()
  const busy = add.isPending || update.isPending
  const err = add.error ?? update.error
  const lockRole = !!member?.isMe

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (role === 'hotel_admin' && !hotelIds.length) return
    if (member) {
      update.mutate({ id: member.id, patch: { fullName, role, hotelIds } }, {
        onSuccess: () => { toast.success('Saved'); onDone() },
      })
    } else {
      add.mutate({ email, fullName, role, hotelIds }, {
        onSuccess: (s) => {
          toast.success(s.invited ? `Invite sent to ${s.email}` : `${s.email} is on the team`, {
            description: s.invited ? 'They choose a password from the email, then sign in at the staff login.' : 'They already had an account: they can sign in now.',
          })
          onDone()
        },
      })
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {!member && (
        <Field label="Work email" hint="New emails get an invite. A guest account can't be made staff.">
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@hotel.com" autoFocus />
        </Field>
      )}
      <Field label="Name">
        <Input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={120} placeholder="As the team knows them" />
      </Field>
      <Field label="Role" hint={lockRole ? "You can't change your own role: ask another main admin." : undefined}>
        <Select value={role} disabled={lockRole} onChange={(e) => setRole(e.target.value as StaffRole)}>
          <option value="hotel_admin">Hotel admin: only the hotels below</option>
          <option value="main_admin">Main admin: every hotel, the team and settings</option>
        </Select>
      </Field>
      {role === 'hotel_admin' && (
        <fieldset>
          <legend className="text-sm font-medium text-text">Hotels</legend>
          <div className="mt-2 grid max-h-56 gap-1.5 overflow-y-auto sm:grid-cols-2">
            {hotels.map((h) => {
              const on = hotelIds.includes(h.id)
              return (
                <label key={h.id} className={cn('flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm transition',
                  on ? 'border-primary bg-primary-soft text-strong' : 'border-border text-muted hover:bg-surface-2')}>
                  <input type="checkbox" className="accent-[var(--color-primary)]" checked={on}
                    onChange={() => setHotelIds(on ? hotelIds.filter((x) => x !== h.id) : [...hotelIds, h.id])} />
                  {h.name}
                </label>
              )
            })}
          </div>
          {!hotelIds.length && <p className="mt-1.5 text-xs text-danger">Choose at least one hotel.</p>}
        </fieldset>
      )}
      {role === 'main_admin' && !lockRole && (
        <p className="flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-xs text-warning"><ShieldCheck className="mt-0.5 size-4 shrink-0" /> A main admin can change every hotel, the team and platform settings.</p>
      )}
      {err && <ErrorNote>{err.message}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={busy || (role === 'hotel_admin' && !hotelIds.length)}>{member ? 'Save' : 'Send invite'}</Button>
      </div>
    </form>
  )
}
