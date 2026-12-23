import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarSync as SyncIcon, Check, Copy, Link2, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'
import { Button, Card, ConfirmModal, ErrorNote, Field, Input } from '../ui'
import { LoadingSpinner, ToneBadge } from '../shared'
import { timeAgo } from '../NotificationBell'
import { calendarSyncQuery, useAddCalendar, useCalendarLink, useRemoveCalendar, useSyncCalendar } from '../../lib/admin-queries'
import { calendarLinkUrl } from '../../lib/calendar-sync-api'
import { isSupabaseConfigured } from '../../lib/supabase'
import { toast } from '../../lib/toast'
import type { CalendarFeed } from '../../lib/types'
import { fmtRange } from '../../lib/utils'

const SHOWN = 6

/**
 * Calendar sync (iCal) for one room: calendars it follows (nights sold on Airbnb, Booking.com… can't be booked here)
 * and its own link for those sites. Front desk sees the dates; owners and managers change things.
 */
export function CalendarSyncCard({ roomId, canEdit }: { roomId: string; canEdit: boolean }) {
  const { data, error, isLoading } = useQuery(calendarSyncQuery(roomId))
  const [all, setAll] = useState(false)
  const nameOf = (feedId: string) => data?.feeds.find((f) => f.id === feedId)?.name ?? 'Another site'
  const clashes = data?.events.filter((e) => e.clash) ?? []

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="flex items-center gap-2 text-lg font-medium text-text"><SyncIcon className="size-4 text-primary" /> Calendar sync</h2>
      <p className="mt-1 text-sm text-muted">
        Is this room also on Airbnb, Booking.com or another site? Swap calendar links so a night sold on one closes on the other.
      </p>
      {isLoading && <div className="mt-4"><LoadingSpinner /></div>}
      {error && <div className="mt-4"><ErrorNote>Couldn't load the calendars: {error.message}</ErrorNote></div>}
      {data && (
        <div className="mt-5 space-y-6">
          {clashes.length > 0 && (
            <div role="alert" className="flex gap-3 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <div>
                <p className="font-semibold">Possible double booking</p>
                {clashes.map((e) => (
                  <p key={e.id}>{nameOf(e.feedId)} has {fmtRange(e.startsOn, e.endsOn)} taken; {e.clash!.reference ? `booking ${e.clash!.reference}` : 'a booking'} here is {fmtRange(e.clash!.checkIn, e.clash!.checkOut)}.</p>
                ))}
                <p>Check both, then move or cancel one.</p>
              </div>
            </div>
          )}

          <section>
            <h3 className="text-sm font-semibold text-strong">1. Bring in dates from other sites</h3>
            {data.feeds.length > 0 && (
              <ul className="mt-3 divide-y divide-border rounded-2xl border border-border">
                {data.feeds.map((f) => <FeedRow key={f.id} feed={f} canEdit={canEdit} dates={data.events.filter((e) => e.feedId === f.id).length} />)}
              </ul>
            )}
            {!canEdit && data.feeds.length === 0 && <p className="mt-2 text-sm text-subtle">This room follows no other calendar.</p>}
            {canEdit && <AddFeed roomId={roomId} />}
          </section>

          {data.events.length > 0 && (
            <section>
              <h3 className="text-sm font-semibold text-strong">Taken on other sites</h3>
              <ul className="mt-2 space-y-1.5">
                {(all ? data.events : data.events.slice(0, SHOWN)).map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm">
                    <span className="font-medium text-text">{fmtRange(e.startsOn, e.endsOn)}</span>
                    {e.clash ? <ToneBadge tone="danger">Clashes with {e.clash.reference || 'a booking here'}</ToneBadge>
                      : <span className="truncate text-xs text-subtle">{nameOf(e.feedId)}{e.kind === 'closed' ? ' · closed' : ''}</span>}
                  </li>
                ))}
              </ul>
              {data.events.length > SHOWN && (
                <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${data.events.length}`}</Button>
              )}
            </section>
          )}

          {canEdit && <OwnLink roomId={roomId} link={data.link} />}

          <p className="text-xs text-subtle">
            We read other calendars about every 20 minutes. Other sites read yours on their own schedule, often every few hours, so
            check before accepting a last-minute booking. Listed on two other sites? Link those two to each other as well: we only send
            out nights booked or blocked here.
          </p>
        </div>
      )}
    </Card>
  )
}

function FeedRow({ feed, dates, canEdit }: { feed: CalendarFeed; dates: number; canEdit: boolean }) {
  const sync = useSyncCalendar()
  const remove = useRemoveCalendar()
  const [removing, setRemoving] = useState(false)
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
      <span className="min-w-0">
        <span className="block truncate font-medium text-text">{feed.name}</span>
        {feed.lastError
          ? <span className="block text-xs text-danger">Not syncing{feed.failingSince ? ` since ${timeAgo(feed.failingSince)}` : ''}: {feed.lastError}. {feed.lastSyncedAt ? 'The last dates we read are kept.' : ''}</span>
          : <span className="block text-xs text-subtle">{feed.lastSyncedAt ? `Read ${timeAgo(feed.lastSyncedAt)} · ${dates === 0 ? 'no dates taken' : `${dates} upcoming`}` : 'Not read yet'}</span>}
      </span>
      {canEdit && (
        <span className="flex shrink-0">
          <Button type="button" size="sm" variant="ghost" aria-label={`Read ${feed.name} now`} title="Read now" loading={sync.isPending}
            onClick={() => sync.mutate(feed.id, {
              onSuccess: (s) => {
                const now = s.feeds.find((f) => f.id === feed.id)
                if (now?.lastError) toast.warning(`Couldn't read ${feed.name}`, { description: now.lastError })
                else toast.success(`${feed.name} is up to date`)
              },
              onError: (err) => toast.fromError(err, 'Could not read the calendar'),
            })}><RefreshCw className="size-4" /></Button>
          <Button type="button" size="sm" variant="ghost" aria-label={`Stop following ${feed.name}`} title="Remove" onClick={() => setRemoving(true)}><Trash2 className="size-4" /></Button>
        </span>
      )}
      <ConfirmModal open={removing} title={`Stop following ${feed.name}?`} confirmLabel="Remove" loading={remove.isPending} onClose={() => setRemoving(false)}
        message={`Nights taken on ${feed.name} can be booked here again straight away, so a double booking becomes possible.`}
        onConfirm={() => remove.mutate(feed.id, {
          onSuccess: () => { toast.success(`${feed.name} removed`); setRemoving(false) },
          onError: (err) => toast.fromError(err, 'Could not remove the calendar'),
        })} />
    </li>
  )
}

function AddFeed({ roomId }: { roomId: string }) {
  const add = useAddCalendar()
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  function submit(e: FormEvent) {
    e.preventDefault()
    add.mutate({ roomId, url, name }, {
      onSuccess: (s) => {
        const f = s.feeds[s.feeds.length - 1]
        const n = s.events.filter((x) => x.feedId === f?.id).length
        toast.success(`Following ${f?.name ?? 'the calendar'}`, {
          description: isSupabaseConfigured ? (n ? `${n} upcoming date${n === 1 ? ' is' : 's are'} now closed here.` : 'It has no upcoming dates yet.') : 'Demo mode adds sample dates; nothing was fetched.',
        })
        setUrl(''); setName('')
      },
    })
  }
  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Field label="Calendar link from the other site"><Input type="text" inputMode="url" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} required maxLength={2000} placeholder="https://www.airbnb.com/calendar/ical/…" /></Field>
      <Field label="Name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Airbnb" /></Field>
      {add.error && <div className="sm:col-span-2"><ErrorNote>{add.error.message}</ErrorNote></div>}
      <div className="sm:col-span-2"><Button type="submit" variant="outline" loading={add.isPending}><Link2 className="size-4" /> Follow this calendar</Button></div>
      <p className="text-xs text-subtle sm:col-span-2">Look in the listing's calendar or availability settings for “Export calendar” or “Sync calendars”, and copy the link it gives you.</p>
    </form>
  )
}

function OwnLink({ roomId, link }: { roomId: string; link: { token: string; lastReadAt: string | null } | null }) {
  const make = useCalendarLink()
  const [replacing, setReplacing] = useState(false)
  const [copied, setCopied] = useState(false)
  const url = link ? calendarLinkUrl(link.token) : ''
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      toast.success('Calendar link copied', { description: 'Paste it where the other site asks for a calendar to import.' })
      setTimeout(() => setCopied(false), 2500)
    } catch {
      toast.error("Couldn't copy: select the link and copy it yourself.")
    }
  }
  return (
    <section>
      <h3 className="text-sm font-semibold text-strong">2. Send this room's dates to other sites</h3>
      <p className="mt-1 text-sm text-muted">Paste this link into the other site's “Import calendar”. It shows dates only, never guests or prices.</p>
      {link ? (
        <>
          <div className="mt-3 flex gap-2">
            <Input readOnly value={url} aria-label="This room's calendar link" onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
            <Button type="button" variant="outline" onClick={copy}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy'}</Button>
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle">
            {!isSupabaseConfigured ? 'A sample link: it works once Roomsville runs on its server.' : link.lastReadAt ? `Last read ${timeAgo(link.lastReadAt)}.` : 'No site has read it yet.'}
            <button type="button" onClick={() => setReplacing(true)} className="font-medium text-primary hover:underline">Replace the link</button>
          </p>
        </>
      ) : (
        <Button type="button" variant="outline" className="mt-3" loading={make.isPending}
          onClick={() => make.mutate({ roomId, renew: false }, { onError: (err) => toast.fromError(err, 'Could not make the link') })}><Link2 className="size-4" /> Get the link</Button>
      )}
      <ConfirmModal open={replacing} title="Replace this link?" message="The current link stops working straight away. Sites that use it need the new one, or they won't see bookings made here."
        confirmLabel="Replace" loading={make.isPending} onClose={() => setReplacing(false)}
        onConfirm={() => make.mutate({ roomId, renew: true }, {
          onSuccess: () => { toast.success('New link ready', { description: 'Paste it into every site that used the old one.' }); setReplacing(false) },
          onError: (err) => toast.fromError(err, 'Could not replace the link'),
        })} />
    </section>
  )
}
