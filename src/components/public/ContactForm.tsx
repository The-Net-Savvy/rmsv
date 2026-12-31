import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CircleCheck, Send } from 'lucide-react'
import { Button, ErrorNote, Field, Input, Select, Textarea } from '../ui'
import { useAuth } from '../../lib/auth'
import { cmsApi, TOPIC_LABEL } from '../../lib/cms-api'
import { browserClientId } from '../../lib/hold'
import { ApiRequestError } from '../../lib/http'
import { hotelSearchQuery } from '../../lib/public-queries'
import { ENQUIRY_TOPICS, type EnquiryTopic } from '../../lib/types'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const REF_RE = /^RV-[0-9A-F]{8}$/

/** Each failure gets its own message: too many messages, a field the server refused, or no connection. */
function describe(err: unknown) {
  if (err instanceof ApiRequestError) {
    if (err.status === 429) return err.message
    if (err.status === 0) return `Your message was not sent: ${err.message}`
    if (err.status === 400) return err.message
    return `Your message was not sent (${err.message}). Please try again in a minute.`
  }
  return err instanceof Error ? err.message : 'Your message was not sent. Please try again.'
}

/**
 * The Contact form (a `contact_form` block). Saved as an enquiry the staff read on Brand & content.
 * `website` is a honeypot: hidden from people (and screen readers), so only bots fill it in.
 */
export function ContactForm({ title, text }: { title?: string; text?: string }) {
  const { user } = useAuth()
  const [form, setForm] = useState({
    name: user?.name ?? '', email: user?.email ?? '', phone: '', topic: 'booking' as EnquiryTopic, hotelId: '', bookingReference: '', message: '', website: '',
  })
  const [problem, setProblem] = useState<string | null>(null)
  const hotels = useQuery({ ...hotelSearchQuery({ sort: 'name', pageSize: 50 }), enabled: form.topic === 'hotel' || form.topic === 'booking' })
  const send = useMutation({
    mutationFn: () => cmsApi.sendEnquiry({
      name: form.name, email: form.email, phone: form.phone || undefined, topic: form.topic, hotelId: form.hotelId || null,
      bookingReference: form.bookingReference || undefined, message: form.message, clientId: browserClientId(), website: form.website,
    }),
    onError: (err) => setProblem(describe(err)),
  })
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => { setForm((f) => ({ ...f, [k]: v })); setProblem(null) }

  function submit(e: FormEvent) {
    e.preventDefault()
    const ref = form.bookingReference.trim().toUpperCase()
    if (!form.name.trim()) return setProblem('Add your name.')
    if (!EMAIL_RE.test(form.email.trim())) return setProblem('Add an email address we can reply to.')
    if (ref && !REF_RE.test(ref)) return setProblem('A booking reference looks like RV-1A2B3C4D (it is in your confirmation email).')
    if (form.message.trim().length < 10) return setProblem('Write a message of at least 10 characters.')
    send.mutate()
  }

  if (send.isSuccess) {
    return (
      <div className="rounded-3xl border border-border bg-surface p-8 text-center" role="status">
        <CircleCheck className="mx-auto size-10 text-success" />
        <h2 className="mt-3 text-xl font-bold text-strong">Thanks, your message is on its way</h2>
        <p className="mt-1 text-sm text-muted">We reply to {form.email.trim()} as soon as we can, usually within a working day.</p>
        <Button variant="outline" className="mt-5" onClick={() => { send.reset(); setForm((f) => ({ ...f, message: '', bookingReference: '' })) }}>
          Send another message
        </Button>
      </div>
    )
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4 rounded-3xl border border-border bg-surface p-6 sm:p-8">
      {(title || text) && (
        <div>
          {title && <h2 className="text-xl font-bold text-strong">{title}</h2>}
          {text && <p className="mt-1 text-sm text-muted">{text}</p>}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your name"><Input value={form.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" maxLength={80} required /></Field>
        <Field label="Email"><Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} autoComplete="email" maxLength={254} required /></Field>
        <Field label="Phone (optional)"><Input type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} autoComplete="tel" maxLength={30} /></Field>
        <Field label="What is it about?">
          <Select value={form.topic} onChange={(e) => set('topic', e.target.value as EnquiryTopic)}>
            {ENQUIRY_TOPICS.map((t) => <option key={t} value={t}>{TOPIC_LABEL[t]}</option>)}
          </Select>
        </Field>
        {(form.topic === 'hotel' || form.topic === 'booking') && (
          <Field label="Property (optional)" hint={hotels.isError ? 'The property list could not be loaded; mention the property in your message.' : undefined}>
            <Select value={form.hotelId} onChange={(e) => set('hotelId', e.target.value)} disabled={!hotels.data}>
              <option value="">{hotels.isPending ? 'Loading properties…' : 'Not about one property'}</option>
              {hotels.data?.items.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </Select>
          </Field>
        )}
        {form.topic === 'booking' && (
          <Field label="Booking reference (optional)">
            <Input value={form.bookingReference} onChange={(e) => set('bookingReference', e.target.value.toUpperCase())} placeholder="RV-1A2B3C4D" maxLength={11} className="font-mono" />
          </Field>
        )}
      </div>
      <Field label="Message" hint={`${form.message.trim().length} / 4,000`}>
        <Textarea rows={6} value={form.message} onChange={(e) => set('message', e.target.value)} maxLength={4000} required />
      </Field>
      {/* Honeypot: off-screen, not focusable and hidden from assistive technology. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-auto size-px overflow-hidden">
        <label>Website <input tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => set('website', e.target.value)} name="website" /></label>
      </div>
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-subtle">We use your details only to reply to this message.</p>
        <Button type="submit" loading={send.isPending}><Send className="size-4" /> Send message</Button>
      </div>
    </form>
  )
}
