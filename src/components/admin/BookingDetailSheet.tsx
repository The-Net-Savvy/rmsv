import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Banknote, History, Mail, Phone, ReceiptText, X } from 'lucide-react'
import { Avatar, Button, ErrorNote, Field, IconButton, Input, Select, StatusBadge } from '../ui'
import { ToneBadge } from '../shared'
import { bookingDetailQuery, useRecordPayment } from '../../lib/admin-queries'
import { PAYMENT_METHOD_LABEL } from '../../lib/admin-api'
import { useUpdateBookingStatus } from '../../lib/queries'
import { toast } from '../../lib/toast'
import { STATUS_LABEL, type BookingDetail, type BookingStatus, type DeskPaymentMethod, type DeskStatus } from '../../lib/types'
import { fmtDate, fmtRange, money, nightsBetween } from '../../lib/utils'

const DESK_LABEL: Record<DeskStatus, string> = { ...STATUS_LABEL, failed: 'Failed at payment', expired: 'Expired' }
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** A side panel with everything about one booking: guest, stay, price, money in and out, and its history. */
export function BookingDetailSheet({ bookingId, onClose }: { bookingId: string | null; onClose: () => void }) {
  useEffect(() => {
    if (!bookingId) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bookingId, onClose])
  const q = useQuery({ ...bookingDetailQuery(bookingId ?? ''), enabled: !!bookingId })
  if (!bookingId) return null
  const b = q.data

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-sm" onMouseDown={onClose}>
      <aside role="dialog" aria-modal="true" aria-label={b ? `Booking ${b.reference}` : 'Booking'} onMouseDown={(e) => e.stopPropagation()}
        className="animate-rise h-full w-full max-w-xl overflow-y-auto bg-surface p-6 shadow-soft">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-subtle">Booking</p>
            <h2 className="truncate text-xl font-semibold text-strong">{b?.reference ?? '…'}</h2>
          </div>
          <IconButton onClick={onClose} aria-label="Close" className="size-9 rounded-xl"><X className="size-4" /></IconButton>
        </div>
        {q.isLoading && <p className="text-sm text-muted">Loading…</p>}
        {q.error && <ErrorNote>Could not load this booking: {q.error.message}</ErrorNote>}
        {b && <Detail b={b} />}
      </aside>
    </div>
  )
}

function Section({ icon: Icon, title, children }: { icon: typeof Mail; title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-strong"><Icon className="size-4 text-primary" /> {title}</h3>
      {children}
    </section>
  )
}

function Detail({ b }: { b: BookingDetail }) {
  const currency = b.currency ?? 'USD'
  const nights = nightsBetween(b.checkIn, b.checkOut)
  const update = useUpdateBookingStatus()
  const party = [b.adults ? `${b.adults} adult${b.adults === 1 ? '' : 's'}` : null,
    b.childAges.length ? `${b.childAges.length} child${b.childAges.length === 1 ? '' : 'ren'} (${b.childAges.join(', ')})` : null].filter(Boolean).join(', ')

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={b.status} />
        <ToneBadge tone={b.paymentStatus === 'paid' ? 'success' : b.paymentStatus === 'refunded' ? 'neutral' : 'warning'}>
          {b.paymentStatus === 'paid' ? 'Paid' : b.paymentStatus === 'refunded' ? 'Refunded' : 'To collect'}
        </ToneBadge>
        <ToneBadge tone="neutral" dot={false}>{b.paymentMethod === 'online' ? 'Paid online' : b.paymentMethod === 'bank_transfer' ? 'Bank transfer' : 'Pay at the hotel'}</ToneBadge>
      </div>

      <div className="mt-5 flex items-center gap-3 rounded-2xl bg-surface-2 p-4">
        <Avatar name={b.guest.fullName} className="size-12" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-text">{b.guest.fullName}{b.guest.registered ? <span className="ml-2 text-xs font-normal text-subtle">has an account</span> : null}</p>
          <p className="flex items-center gap-1.5 truncate text-xs text-muted"><Mail className="size-3.5" /> {b.guest.email}</p>
          {b.guest.phone && <p className="flex items-center gap-1.5 text-xs text-muted"><Phone className="size-3.5" /> {b.guest.phone}</p>}
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-xs text-subtle">Room</dt><dd className="font-medium text-text">
          <Link to="/dashboard/rooms/$roomId" params={{ roomId: b.roomId }} className="hover:text-primary">{b.room.name}</Link>
          {b.room.hotelName && <span className="block text-xs text-subtle">{b.room.hotelName}</span>}
        </dd></div>
        <div><dt className="text-xs text-subtle">Stay</dt><dd className="font-medium text-text">{fmtRange(b.checkIn, b.checkOut)}<span className="block text-xs text-subtle">{nights} night{nights === 1 ? '' : 's'}{party ? ` · ${party}` : ''}</span></dd></div>
        {b.specialRequests && <div className="col-span-2"><dt className="text-xs text-subtle">Special requests</dt><dd className="text-text">{b.specialRequests}</dd></div>}
        {b.notes && <div className="col-span-2"><dt className="text-xs text-subtle">Notes</dt><dd className="text-muted">{b.notes}</dd></div>}
      </dl>

      <div className="mt-4 flex items-center gap-3">
        <span className="text-sm text-muted">Status</span>
        <Select aria-label="Change status" value={b.status} disabled={update.isPending} wrapperClassName="w-44" className="h-9 rounded-xl text-xs"
          onChange={(e) => {
            const next = e.target.value as BookingStatus
            update.mutate({ id: b.id, status: next }, {
              onSuccess: () => toast.success(`${b.reference} marked ${STATUS_LABEL[next].toLowerCase()}`),
              onError: (err) => toast.fromError(err, 'Could not change the booking status'),
            })
          }}>
          {(Object.keys(STATUS_LABEL) as BookingStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </Select>
      </div>

      <Section icon={ReceiptText} title="Price">
        <div className="space-y-1.5 rounded-2xl bg-surface-2 px-4 py-3 text-sm">
          {b.nightlyRate != null && <Row label={`${money(b.nightlyRate, currency)} × ${nights} night${nights === 1 ? '' : 's'}`} value={money(b.roomTotal ?? 0, currency)} />}
          {!!b.childFees && <Row label="Children" value={money(b.childFees, currency)} />}
          {b.services.map((s) => <Row key={s.id} label={`${s.service?.name ?? 'Extra'} × ${s.quantity}`} value={money(s.total, currency)} />)}
          {!!b.taxTotal && <Row label="Taxes and fees" value={money(b.taxTotal, currency)} />}
          <Row label="Total" value={money(Number(b.total), currency)} strong />
        </div>
      </Section>

      <Section icon={Banknote} title="Payments">
        {b.payments.length === 0 ? <p className="text-sm text-muted">Nothing paid yet.</p> : (
          <ul className="divide-y divide-border rounded-2xl border border-border text-sm">
            {b.payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="min-w-0">
                  <span className="block font-medium text-text">{p.kind === 'refund' ? 'Refund' : p.provider === 'desk' ? PAYMENT_METHOD_LABEL[p.method!] : 'Paid online'}</span>
                  <span className="block text-xs text-subtle">{when(p.createdAt)}{p.recordedByName ? ` · by ${p.recordedByName}` : ''}{p.provider === 'simulated' ? ' · simulated' : ''}</span>
                </span>
                <span className={p.amount < 0 ? 'font-semibold text-danger' : 'font-semibold text-success'}>{money(p.amount, p.currency)}</span>
              </li>
            ))}
          </ul>
        )}
        {b.refunds.length > 0 && (
          <p className="mt-2 text-xs text-subtle">Refunds: {b.refunds.map((r) => `${r.reference} ${money(r.amount, r.currency)} (${r.status})`).join(' · ')}</p>
        )}
        <div className="mt-3 flex justify-between text-sm"><span className="text-muted">Paid</span><span className="font-semibold text-text">{money(b.paid, currency)}</span></div>
        <div className="flex justify-between text-sm"><span className="text-muted">Still to collect</span><span className="font-semibold text-text">{money(b.owed, currency)}</span></div>
        {b.owed > 0 && b.paymentMethod !== 'online' && <PaymentForm b={b} />}
      </Section>

      <Section icon={History} title="History">
        <ol className="space-y-3 border-l border-border pl-4 text-sm">
          {b.history.map((h) => (
            <li key={h.id} className="relative">
              <span aria-hidden className="absolute -left-[21px] top-1.5 size-2.5 rounded-full bg-primary" />
              <p className="font-medium text-text">{h.fromStatus ? `${DESK_LABEL[h.fromStatus]} → ${DESK_LABEL[h.toStatus]}` : `Booked (${DESK_LABEL[h.toStatus].toLowerCase()})`}</p>
              <p className="text-xs text-subtle">
                {when(h.createdAt)} · {h.actorKind === 'staff' ? `staff${h.actorName ? `: ${h.actorName}` : ''}` : h.actorKind === 'guest' ? 'the guest' : 'the system'}
              </p>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-xs text-subtle">Made {fmtDate(b.createdAt.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })}</p>
      </Section>
    </>
  )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className={strong ? 'flex justify-between border-t border-border pt-1.5 font-semibold text-strong' : 'flex justify-between text-muted'}><span>{label}</span><span>{value}</span></div>
}

/** Record money taken at the desk: never more than is still owed. */
function PaymentForm({ b }: { b: BookingDetail }) {
  const record = useRecordPayment()
  const [amount, setAmount] = useState(String(b.owed))
  const [method, setMethod] = useState<DeskPaymentMethod>('cash')
  useEffect(() => { setAmount(String(b.owed)) }, [b.owed])
  function submit(e: FormEvent) {
    e.preventDefault()
    record.mutate({ bookingId: b.id, amount: Number(amount), method }, {
      onSuccess: (d) => toast.success(`Recorded ${money(Number(amount), b.currency ?? 'USD')} for ${b.reference}`,
        { description: d.owed > 0 ? `${money(d.owed, b.currency ?? 'USD')} still to collect.` : 'Paid in full.' }),
    })
  }
  return (
    <form onSubmit={submit} className="mt-4 space-y-3 rounded-2xl border border-border p-4">
      <p className="text-sm font-medium text-text">Record a payment at the desk</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label={`Amount (${b.currency ?? 'USD'})`}><Input type="number" min="0.01" step="0.01" max={b.owed} value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <Field label="How">
          <Select value={method} onChange={(e) => setMethod(e.target.value as DeskPaymentMethod)}>
            {(Object.keys(PAYMENT_METHOD_LABEL) as DeskPaymentMethod[]).map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
          </Select>
        </Field>
      </div>
      {record.error && <ErrorNote>{record.error.message}</ErrorNote>}
      <Button type="submit" size="sm" loading={record.isPending}><Banknote className="size-4" /> Record payment</Button>
    </form>
  )
}
