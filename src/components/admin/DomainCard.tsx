import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Globe, Trash2 } from 'lucide-react'
import { content } from '../../lib/content-api'
import { toast } from '../../lib/toast'
import type { ContentHotelDetail } from '../../lib/types'
import { ToneBadge } from '../shared'
import { Button, Card, ConfirmModal, Field, Input } from '../ui'

/** The property's own web address (Scale and Enterprise). The owner asks; Roomsville connects it by hand. */
export function DomainCard({ hotel }: { hotel: ContentHotelDetail }) {
  const qc = useQueryClient()
  const [domain, setDomain] = useState('')
  const [removing, setRemoving] = useState(false)
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['hotels'] }); void qc.invalidateQueries({ queryKey: ['platform'] }) }
  const ask = useMutation({
    mutationFn: () => content.requestDomain(hotel.id, domain),
    onSuccess: (d) => { toast.success(`We'll connect ${d.domain}`, { description: "We'll contact you with what to change where you bought it." }); setDomain(''); refresh() },
    onError: (err) => toast.fromError(err, 'Could not ask for the domain'),
  })
  const remove = useMutation({
    mutationFn: () => content.removeDomain(hotel.id),
    onSuccess: () => { toast.success('Your own domain is off'); setRemoving(false); refresh() },
    onError: (err) => toast.fromError(err, 'Could not remove the domain'),
  })
  const d = hotel.customDomain
  return (
    <Card className="p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><Globe className="size-5 text-primary" /> Your own domain</h2>
      {d ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-border p-4">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 font-semibold text-strong">{d.domain}
              {d.status === 'connected' ? <ToneBadge tone="success">Connected</ToneBadge> : <ToneBadge tone="warning">We're connecting it</ToneBadge>}</p>
            <p className="mt-0.5 text-sm text-muted">{d.status === 'connected' ? 'Guests can use it as well as your Roomsville address.' : "We'll contact you with the settings to change where you bought the domain. Your Roomsville address works in the meantime."}</p>
          </div>
          {d.status === 'connected' && <a href={`https://${d.domain}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">Open <ExternalLink className="size-4" /></a>}
          <Button size="sm" variant="ghost" aria-label={`Remove ${d.domain}`} onClick={() => setRemoving(true)}><Trash2 className="size-4 text-danger" /></Button>
        </div>
      ) : (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); ask.mutate() }} className="mt-2 space-y-4">
          <p className="text-sm text-muted">Already own a name like lekkistays.com? Tell us and we'll connect it to this site for you.</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1"><Field label="Domain"><Input required maxLength={253} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="lekkistays.com" autoCapitalize="none" /></Field></div>
            <Button type="submit" loading={ask.isPending}>Ask us to connect it</Button>
          </div>
        </form>
      )}
      <ConfirmModal open={removing} title={`Stop using ${d?.domain}?`} confirmLabel="Remove" loading={remove.isPending} onClose={() => setRemoving(false)} onConfirm={() => remove.mutate()}
        message="It stops opening this property's site. Your Roomsville address carries on working." />
    </Card>
  )
}
