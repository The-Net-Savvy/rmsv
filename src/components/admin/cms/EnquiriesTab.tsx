import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Archive, Building2, Check, Inbox, Mail, MailOpen, Phone, Reply } from 'lucide-react'
import { Button, Card, ErrorNote, Skeleton } from '../../ui'
import { ListPagination, ToneBadge, type StatusTone } from '../../shared'
import { timeAgo } from '../../NotificationBell'
import { ENQUIRY_STATUS_LABEL, TOPIC_LABEL } from '../../../lib/cms-api'
import { enquiriesQuery, useSetEnquiryStatus } from '../../../lib/cms-queries'
import { toast } from '../../../lib/toast'
import type { Enquiry, EnquiryFilter, EnquiryStatus } from '../../../lib/types'
import { cn } from '../../../lib/utils'

const FILTERS: { value: EnquiryFilter; label: string }[] = [
  { value: 'open', label: 'To handle' }, { value: 'new', label: 'New' }, { value: 'replied', label: 'Replied' },
  { value: 'archived', label: 'Archived' }, { value: 'all', label: 'All' },
]
const TONE: Record<EnquiryStatus, StatusTone> = { new: 'info', read: 'neutral', replied: 'success', archived: 'neutral' }
const PAGE_SIZE = 20

/** The Contact form's messages. RLS decides who sees which (main admin: all; hotel admins: their hotels). */
export function EnquiriesTab() {
  const [status, setStatus] = useState<EnquiryFilter>('open')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState<string | null>(null)
  const { data, error, isPending, isPlaceholderData } = useQuery(enquiriesQuery({ status, page, pageSize: PAGE_SIZE }))
  const counts = data?.counts
  const countFor = (f: EnquiryFilter) => !counts ? null : f === 'open' ? counts.new + counts.read : f === 'all' ? null : counts[f]

  return (
    <Card className="p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-strong">Enquiries</h2>
          <p className="mt-1 text-sm text-muted">
            {data?.scope === 'hotels' ? 'Messages that name one of the properties you manage.' : 'Every message sent through the Contact page.'} Reply by email; then mark it replied.
          </p>
        </div>
        <div role="tablist" aria-label="Filter messages" className="flex flex-wrap gap-1 rounded-2xl bg-surface-2 p-1">
          {FILTERS.map((f) => {
            const n = countFor(f.value)
            return (
              <button key={f.value} type="button" role="tab" aria-selected={status === f.value} onClick={() => { setStatus(f.value); setPage(1); setOpenId(null) }}
                className={cn('rounded-xl px-3 py-1.5 text-sm font-medium transition', status === f.value ? 'bg-surface text-strong shadow-sm' : 'text-muted hover:text-strong')}>
                {f.label}{n ? <span className="ml-1 text-xs text-subtle">{n}</span> : null}
              </button>
            )
          })}
        </div>
      </div>
      {error ? <ErrorNote>{error.message}</ErrorNote> : isPending ? <Skeleton className="h-64 rounded-3xl" /> : data.items.length === 0 ? (
        <div className="py-14 text-center">
          <Inbox className="mx-auto size-10 text-subtle" />
          <p className="mt-3 font-medium text-strong">{status === 'open' ? 'Nothing to handle' : 'No messages here'}</p>
          <p className="mt-1 text-sm text-muted">New messages from the Contact page appear here, and as a notification.</p>
        </div>
      ) : (
        <>
          <ul className={cn('divide-y divide-border', isPlaceholderData && 'opacity-60')}>
            {data.items.map((e) => <EnquiryRow key={e.id} e={e} open={openId === e.id} onToggle={() => setOpenId(openId === e.id ? null : e.id)} />)}
          </ul>
          <ListPagination className="mt-4" page={data.page} pageSize={data.pageSize} total={data.total} noun="messages" onPageChange={setPage} />
        </>
      )}
    </Card>
  )
}

function EnquiryRow({ e, open, onToggle }: { e: Enquiry; open: boolean; onToggle: () => void }) {
  const setStatus = useSetEnquiryStatus()
  const change = (status: EnquiryStatus, note?: string) => setStatus.mutate({ id: e.id, status }, {
    onSuccess: () => { if (note) toast.success(note) },
    onError: (err) => toast.fromError(err, 'Could not update the message'),
  })
  const expand = () => {
    onToggle()
    if (!open && e.status === 'new') change('read')
  }
  // The guest's email stays out of the URL: only the subject line is prefilled.
  const subject = encodeURIComponent(`Re: your message to us${e.bookingReference ? ` (${e.bookingReference})` : ''}`)

  return (
    <li className="py-3">
      <button type="button" onClick={expand} aria-expanded={open} className="flex w-full items-start gap-3 text-left">
        <span className={cn('mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl', e.status === 'new' ? 'bg-primary-soft text-primary' : 'bg-surface-2 text-subtle')}>
          {e.status === 'new' ? <Mail className="size-4" /> : <MailOpen className="size-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className={cn('text-sm text-strong', e.status === 'new' && 'font-semibold')}>{e.name}</span>
            <span className="text-xs text-subtle">{TOPIC_LABEL[e.topic]}{e.hotelName ? ` · ${e.hotelName}` : ''}</span>
          </span>
          <span className={cn('mt-0.5 block text-sm text-muted', !open && 'truncate')}>{e.message}</span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <ToneBadge tone={TONE[e.status]}>{ENQUIRY_STATUS_LABEL[e.status]}</ToneBadge>
          <span className="text-xs text-subtle">{timeAgo(e.createdAt)}</span>
        </span>
      </button>
      {open && (
        <div className="ml-12 mt-3 space-y-3 rounded-2xl bg-surface-2 p-4 text-sm">
          <p className="whitespace-pre-line leading-relaxed text-text">{e.message}</p>
          <dl className="grid gap-1 text-muted sm:grid-cols-2">
            <div className="flex items-center gap-2"><Mail className="size-4" /><a href={`mailto:${e.email}?subject=${subject}`} className="text-primary underline-offset-2 hover:underline">{e.email}</a></div>
            {e.phone && <div className="flex items-center gap-2"><Phone className="size-4" />{e.phone}</div>}
            {e.hotelName && <div className="flex items-center gap-2"><Building2 className="size-4" />{e.hotelName}</div>}
            {e.bookingReference && <div className="font-mono">{e.bookingReference}</div>}
            <div className="text-xs text-subtle">{new Date(e.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}{e.userId ? ' · signed in' : ''}</div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <a href={`mailto:${e.email}?subject=${subject}`} className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-hover">
              <Reply className="size-4" /> Reply by email
            </a>
            {e.status !== 'replied' && <Button size="sm" variant="outline" loading={setStatus.isPending} onClick={() => change('replied', 'Marked as replied')}><Check className="size-4" /> Mark replied</Button>}
            {e.status !== 'archived' && <Button size="sm" variant="ghost" onClick={() => change('archived', 'Archived')}><Archive className="size-4" /> Archive</Button>}
            {(e.status === 'archived' || e.status === 'replied') && <Button size="sm" variant="ghost" onClick={() => change('read', 'Moved back to “To handle”')}>Reopen</Button>}
          </div>
        </div>
      )}
    </li>
  )
}
