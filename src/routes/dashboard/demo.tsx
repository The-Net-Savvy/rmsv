/**
 * Book a demo: an owner asks for a call after signing up (phone, when suits them, what they want to see). The super
 * admin is notified and confirms a time; this page then shows when, with the meeting link if there is one. One open
 * request per organization; the owner may cancel it and ask again.
 */
import { useState, type FormEvent } from 'react'
import { queryOptions, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CalendarCheck, Clock, ExternalLink, PhoneCall } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input, Textarea } from '../../components/ui'
import { ToneBadge, type StatusTone } from '../../components/shared'
import { useStaffAuth } from '../../lib/auth'
import { demoRequestProblem, demoRequestsApi, isOpen } from '../../lib/demo-requests-api'
import { toast } from '../../lib/toast'
import type { DemoRequest, DemoRequestStatus } from '../../lib/types'

export const demoRequestsQuery = (status: 'open' | 'all' = 'all') =>
  queryOptions({ queryKey: ['demo-requests', status], queryFn: () => demoRequestsApi.list(status) })

export const DEMO_STATUS: Record<DemoRequestStatus, { tone: StatusTone; label: string }> = {
  requested: { tone: 'warning', label: 'Waiting for a time' },
  confirmed: { tone: 'success', label: 'Booked' },
  completed: { tone: 'neutral', label: 'Done' },
  cancelled: { tone: 'neutral', label: 'Cancelled' },
}
export const whenLabel = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })

export function DemoRequestPage() {
  const { user } = useStaffAuth()
  const { data: requests } = useSuspenseQuery(demoRequestsQuery())
  const owned = (user?.organizations ?? []).filter((o) => o.role === 'owner')

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <p className="text-sm font-semibold text-primary">Free, about 30 minutes</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-strong">Book a demo call</h1>
        <p className="mt-2 text-muted">
          We'll walk you through setting up your property, taking bookings and payments, and answer your questions.
          Tell us when suits you and we'll confirm a time by email.
        </p>
      </header>

      {user?.role === 'main_admin' ? (
        <Card className="p-6 text-sm text-muted">
          Owners ask for demo calls here. You see and schedule them in <Link to="/dashboard/platform" className="font-semibold text-primary hover:underline">Platform</Link>.
        </Card>
      ) : owned.length === 0 ? (
        <Card className="p-6 text-sm text-muted">Only an owner of your organization can book a demo. Ask them to book one.</Card>
      ) : (
        owned.map((o) => {
          const mine = requests.filter((r) => r.organizationId === o.id)
          const open = mine.find(isOpen)
          return (
            <section key={o.id} className="space-y-4" aria-label={o.name}>
              {owned.length > 1 && <h2 className="text-lg font-semibold text-strong">{o.name}</h2>}
              {open ? <OpenRequest r={open} /> : <RequestForm organizationId={o.id} defaultName={user?.name ?? ''} />}
              {mine.filter((r) => r !== open).length > 0 && (
                <Card className="p-0">
                  <h3 className="border-b border-border px-5 py-3 text-sm font-semibold text-strong">Earlier requests</h3>
                  <ul className="divide-y divide-border">
                    {mine.filter((r) => r !== open).map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                        <span className="text-text">Asked {new Date(r.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                          {r.scheduledAt && <span className="text-muted"> · call {whenLabel(r.scheduledAt)}</span>}</span>
                        <ToneBadge tone={DEMO_STATUS[r.status].tone}>{DEMO_STATUS[r.status].label}</ToneBadge>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </section>
          )
        })
      )}
    </div>
  )
}

function RequestForm({ organizationId, defaultName }: { organizationId: string; defaultName: string }) {
  const qc = useQueryClient()
  const [name, setName] = useState(defaultName)
  const [phone, setPhone] = useState('')
  const [preferredTimes, setPreferredTimes] = useState('')
  const [notes, setNotes] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const send = useMutation({
    mutationFn: () => demoRequestsApi.request({ organizationId, name, phone, preferredTimes, notes }),
    onSuccess: () => {
      toast.success('Demo requested', { description: "We'll confirm a time by email." })
      void qc.invalidateQueries({ queryKey: ['demo-requests'] })
    },
    onError: (err) => toast.fromError(err, 'Could not send your demo request'),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const p = demoRequestProblem({ organizationId, name, phone, preferredTimes, notes })
    setProblem(p)
    if (!p) send.mutate()
  }
  return (
    <Card className="p-6">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="Your name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="name" required />
        </Field>
        <Field label="Phone number" hint="We'll call this number if there's no meeting link.">
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} type="tel" autoComplete="tel" placeholder="+234 803 000 0000" required />
        </Field>
        <div className="sm:col-span-2">
          <Field label="When suits you?" hint="Days and times, with your time zone.">
            <Input value={preferredTimes} onChange={(e) => setPreferredTimes(e.target.value)} maxLength={300} placeholder="Weekdays after 2pm, Lagos time" required />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="What would you like to see? (optional)">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={3}
              placeholder="For example: online payments, adding rooms, the booking widget for our website" />
          </Field>
        </div>
        {problem && <div className="sm:col-span-2"><ErrorNote>{problem}</ErrorNote></div>}
        <div className="sm:col-span-2">
          <Button type="submit" loading={send.isPending}><PhoneCall className="size-4" /> Request a demo</Button>
        </div>
      </form>
    </Card>
  )
}

function OpenRequest({ r }: { r: DemoRequest }) {
  const qc = useQueryClient()
  const cancel = useMutation({
    mutationFn: () => demoRequestsApi.cancel(r.id),
    onSuccess: () => {
      toast.success('Demo request cancelled', { description: 'You can ask for another one whenever suits you.' })
      void qc.invalidateQueries({ queryKey: ['demo-requests'] })
    },
    onError: (err) => toast.fromError(err, 'Could not cancel your demo request'),
  })
  const booked = r.status === 'confirmed' && r.scheduledAt
  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-start gap-4">
        <div className={booked ? 'grid size-12 place-items-center rounded-2xl bg-success-soft text-success' : 'grid size-12 place-items-center rounded-2xl bg-warning-soft text-warning'}>
          {booked ? <CalendarCheck className="size-6" /> : <Clock className="size-6" />}
        </div>
        <div className="min-w-0 flex-1">
          <ToneBadge tone={DEMO_STATUS[r.status].tone}>{DEMO_STATUS[r.status].label}</ToneBadge>
          {booked ? (
            <>
              <p className="mt-2 text-xl font-semibold text-strong">{whenLabel(r.scheduledAt!)}</p>
              <p className="mt-1 text-sm text-muted">{r.meetingLink ? 'Join with the link below at that time.' : `We'll call you on ${r.phone}.`}</p>
              {r.meetingLink && (
                <a href={r.meetingLink} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
                  Join the call <ExternalLink className="size-3.5" />
                </a>
              )}
              {r.message && <p className="mt-3 rounded-2xl bg-surface-2 p-3 text-sm text-text">{r.message}</p>}
            </>
          ) : (
            <>
              <p className="mt-2 text-lg font-semibold text-strong">We've got your request</p>
              <p className="mt-1 text-sm text-muted">We'll confirm a time by email to {r.contactEmail}. You asked for: {r.preferredTimes}.</p>
            </>
          )}
        </div>
      </div>
      <div className="mt-5 border-t border-border pt-4">
        <Button variant="outline" size="sm" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel this request</Button>
      </div>
    </Card>
  )
}
