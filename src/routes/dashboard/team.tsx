import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mail, Pencil, Send, ShieldCheck, Trash2, UserPlus, UsersRound } from 'lucide-react'
import { BannerBar, BannerStats, PageBanner } from '../../components/PageBanner'
import { ToneBadge, type StatusTone } from '../../components/shared'
import { Avatar, Button, Card, ConfirmModal, ErrorNote, Field, IconButton, Input, Modal, Select, Skeleton } from '../../components/ui'
import { hotelsQuery } from '../../lib/content-queries'
import { IMG } from '../../lib/seed'
import { Link } from '@tanstack/react-router'
import { useStaffAuth } from '../../lib/auth'
import { useStaffPermissions } from '../../lib/permissions'
import { PLAN_LIMITS, PLAN_NAME } from '../../lib/plans'
import { roleOf, TEAM_ROLE_LABEL } from '../../lib/team-api'
import { teamQuery, useAddStaff, useRemoveStaff, useResendInvite, useUpdateStaff } from '../../lib/team-queries'
import { toast } from '../../lib/toast'
import type { StaffMember, Team, TeamRole } from '../../lib/types'
import { cn, fmtDate } from '../../lib/utils'

/** What each role may do, as the form explains it (Stage 18.3). Postgres enforces it. */
const ROLE_HELP: Record<TeamRole, string> = {
  owner: 'Everything in the organization, including the team.',
  manager: 'Everything in their properties except the team.',
  front_desk: 'Bookings, check-in and check-out, desk bookings, payments and guests. No prices, rooms, settings, reviews or earnings.',
  website: 'Only the property\'s website: its words, photos and colours. No bookings, guests, payments, rooms, prices or earnings.',
  main_admin: 'Every organization and property, the team and platform settings.',
}
const ROLE_TONE: Record<TeamRole, StatusTone> = { main_admin: 'accent', owner: 'success', manager: 'info', front_desk: 'neutral', website: 'warning' }

/** A shortlet's "front desk" is a host: same login, plainer word. */
const roleLabel = (r: TeamRole, shortlet: boolean) => (r === 'front_desk' && shortlet ? 'Host' : TEAM_ROLE_LABEL[r])

/** "Business covers 3 people besides you", for plans with a team limit. */
function TeamLimit() {
  const org = useStaffAuth().user?.organizations?.find((o) => o.role === 'owner')
  const plan = org?.subscription !== 'trial' && org?.plan && org.plan !== 'enterprise' ? org.plan : null
  const team = plan ? PLAN_LIMITS[plan].team : undefined
  if (!plan || team === undefined) return null
  return (
    <p className="mt-3 px-1 text-sm text-muted">
      {team === 0 ? `${PLAN_NAME[plan]} is for one person.` : `${PLAN_NAME[plan]} covers ${team} team members besides you.`}{' '}
      <Link to="/dashboard/billing" className="font-semibold text-primary hover:underline">See plans</Link>
    </p>
  )
}

export function TeamPage() {
  const { shortlet } = useStaffPermissions()
  const { data, error, isPending } = useQuery(teamQuery())
  const { data: hotels = [] } = useQuery(hotelsQuery())
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<StaffMember | null>(null)
  const [removing, setRemoving] = useState<StaffMember | null>(null)
  const remove = useRemoveStaff()
  const resend = useResendInvite()
  const items = data?.items ?? []
  const hotelName = (id: string) => hotels.find((h) => h.id === id)?.name ?? 'A property'
  const canEdit = !!data?.canEdit
  // Owners include main admins who own an organization; the others count by their role.
  const count = (r: TeamRole) => items.filter((s) => (r === 'owner' ? s.memberships.some((m) => m.role === 'owner') : roleOf(s) === r)).length
  const pending = items.filter((s) => s.invitePending).length

  const where = (s: StaffMember) => {
    if (s.role === 'main_admin') return 'Every property'
    const m = s.memberships[0]
    if (!m) return 'No properties you share'
    const org = data && data.organizations.length > 1 ? `${m.organizationName}: ` : ''
    return org + (m.allProperties ? 'every property' : s.hotelIds.map(hotelName).join(' · ') || 'no properties you share')
  }

  return (
    <div>
      <PageBanner
        image={IMG.exterior}
        chip={data ? `${pending} invite${pending === 1 ? '' : 's'} waiting` : 'Loading the team'}
        eyebrow="Team"
        title="Who does what,"
        accent="where."
        subtitle={`Owners run the team. Managers run their properties. ${shortlet ? 'Hosts handle' : 'Front desk handles'} bookings and payments. Website managers edit the website. The database enforces each role, not just this page.`}
        aside={<BannerStats items={[
          { label: 'Staff', value: data ? items.length : '–' },
          { label: 'Owners', value: data ? count('owner') : '–' },
          { label: 'Managers', value: data ? count('manager') : '–' },
          { label: shortlet ? 'Hosts' : 'Front desk', value: data ? count('front_desk') : '–' },
        ]} />}
        overlap
      />
      <BannerBar className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="px-3 text-sm text-muted">{canEdit ? 'Invite someone by email: they choose their own password.' : 'Only an owner can change the team.'}</p>
        {canEdit && <Button onClick={() => setAdding(true)}><UserPlus className="size-4" /> Add staff</Button>}
      </BannerBar>
      <TeamLimit />

      <div className="mt-6 space-y-3">
        {error ? <ErrorNote>{error.message}</ErrorNote>
          : isPending ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-3xl" />)
          : items.length === 0 ? (
            <Card className="p-10 text-center"><UsersRound className="mx-auto size-9 text-primary" /><p className="mt-3 text-sm text-muted">Nobody here yet.</p></Card>
          ) : items.map((s) => {
            const role = roleOf(s)
            const editable = canEdit && (s.role !== 'main_admin' || !!data?.canAddMainAdmins)
            return (
              <Card key={s.id} className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
                <Avatar name={s.fullName || s.email} className="size-12 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-strong">{s.fullName || s.email}</p>
                    {s.isMe && <span className="rounded-md bg-surface-3 px-1.5 text-xs text-muted">You</span>}
                    <ToneBadge tone={ROLE_TONE[role]}>{roleLabel(role, shortlet)}</ToneBadge>
                    {s.role === 'main_admin' && s.memberships.some((m) => m.role === 'owner') && <ToneBadge tone="success">Owner</ToneBadge>}
                    {s.invitePending && <ToneBadge tone="warning">Invite sent</ToneBadge>}
                  </div>
                  <p className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-muted"><Mail className="size-3.5 shrink-0" />{s.email}</p>
                  <p className="mt-1 text-xs text-subtle">
                    {where(s)}
                    {' · '}{s.invitePending ? `invited ${fmtDate(s.createdAt.slice(0, 10))}` : s.lastSignInAt ? `last signed in ${fmtDate(s.lastSignInAt.slice(0, 10))}` : 'never signed in'}
                  </p>
                </div>
                {editable && (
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
            )
          })}
      </div>

      {data && <StaffModal open={adding} onClose={() => setAdding(false)} hotels={hotels} team={data} />}
      {data && <StaffModal open={!!editing} member={editing} onClose={() => setEditing(null)} hotels={hotels} team={data} />}
      <ConfirmModal
        open={!!removing}
        title={`Remove ${removing?.fullName || removing?.email}?`}
        message="They lose access to the dashboard straight away. Bookings and history they touched keep their name. You can add them back later."
        confirmLabel="Remove"
        loading={remove.isPending}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && remove.mutate({ id: removing.id, organizationId: removing.role === 'main_admin' ? undefined : removing.memberships[0]?.organizationId }, {
          onSuccess: () => { toast.success(`${removing.fullName || removing.email} is off the team`); setRemoving(null) },
          onError: (e) => toast.fromError(e, 'Could not remove them'),
        })}
      />
    </div>
  )
}

type HotelOption = { id: string; name: string }

function StaffModal({ open, onClose, member, hotels, team }: { open: boolean; onClose: () => void; member?: StaffMember | null; hotels: HotelOption[]; team: Team }) {
  return (
    <Modal open={open} onClose={onClose} title={member ? `Edit ${member.fullName || member.email}` : 'Add staff'}>
      {open && <StaffForm key={member?.id ?? 'new'} member={member ?? null} hotels={hotels} team={team} onDone={onClose} />}
    </Modal>
  )
}

function StaffForm({ member, hotels, team, onDone }: { member: StaffMember | null; hotels: HotelOption[]; team: Team; onDone: () => void }) {
  const { shortlet } = useStaffPermissions()
  const current = member?.memberships[0]
  const [email, setEmail] = useState(member?.email ?? '')
  const [fullName, setFullName] = useState(member?.fullName ?? '')
  const [role, setRole] = useState<TeamRole>(member ? roleOf(member) : 'front_desk')
  const [organizationId, setOrganizationId] = useState(current?.organizationId ?? team.organizations[0]?.id ?? '')
  const [allProperties, setAllProperties] = useState(current?.allProperties ?? false)
  const [hotelIds, setHotelIds] = useState<string[]>(current?.allProperties ? [] : member?.hotelIds ?? [])
  const add = useAddStaff()
  const update = useUpdateStaff()
  const busy = add.isPending || update.isPending
  const err = add.error ?? update.error
  const lockRole = !!member?.isMe
  const inOrg = role !== 'main_admin'
  const everyProperty = role === 'owner' || allProperties
  const missingProperty = inOrg && !everyProperty && !hotelIds.length
  const roles: TeamRole[] = ['owner', 'manager', 'front_desk', 'website', ...(team.canAddMainAdmins ? ['main_admin' as const] : [])]

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (missingProperty) return
    const place = inOrg ? { organizationId: organizationId || undefined, allProperties: everyProperty, hotelIds: everyProperty ? [] : hotelIds } : { hotelIds: [] }
    if (member) {
      update.mutate({ id: member.id, patch: { fullName, role, ...place } }, {
        onSuccess: () => { toast.success('Saved'); onDone() },
      })
    } else {
      add.mutate({ email, fullName, role, ...place }, {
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
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" autoFocus />
        </Field>
      )}
      <Field label="Name">
        <Input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={120} placeholder="As the team knows them" />
      </Field>
      <Field label="Role" hint={lockRole ? "You can't change your own role: ask another owner." : ROLE_HELP[role]}>
        <Select value={role} disabled={lockRole} onChange={(e) => setRole(e.target.value as TeamRole)}>
          {roles.map((r) => <option key={r} value={r}>{roleLabel(r, shortlet)}</option>)}
        </Select>
      </Field>
      {inOrg && team.organizations.length > 1 && !member && (
        <Field label="Organization">
          <Select value={organizationId} onChange={(e) => { setOrganizationId(e.target.value); setHotelIds([]) }}>
            {team.organizations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </Field>
      )}
      {inOrg && role !== 'owner' && (
        <fieldset>
          <legend className="text-sm font-medium text-text">Properties</legend>
          <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-text">
            <input type="checkbox" className="accent-[var(--color-primary)]" checked={allProperties} onChange={(e) => setAllProperties(e.target.checked)} />
            Every property, including ones added later
          </label>
          {!allProperties && (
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
          )}
          {missingProperty && <p className="mt-1.5 text-xs text-danger">Choose at least one property, or give them every property.</p>}
        </fieldset>
      )}
      {role === 'owner' && <p className="text-xs text-muted">Owners always cover every property.</p>}
      {role === 'main_admin' && !lockRole && (
        <p className="flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-xs text-warning"><ShieldCheck className="mt-0.5 size-4 shrink-0" /> A main admin can change every organization, the team and platform settings.</p>
      )}
      {err && <ErrorNote>{err.message}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={busy || missingProperty}>{member ? 'Save' : 'Send invite'}</Button>
      </div>
    </form>
  )
}
