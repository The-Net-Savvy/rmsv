import { useState } from 'react'
import { Check, Copy, Landmark } from 'lucide-react'
import { cn, moneyExact } from '../../lib/utils'

/**
 * Where a guest sends a bank transfer. These are SAMPLE details for now (no hotel has entered its own account yet):
 * replace them with the hotel's real account before taking live bookings.
 */
export const SAMPLE_BANK_ACCOUNT = { bank: 'Sample Bank (demo details)', accountNumber: '0123456789' } as const

export function BankDetails({ hotelName, amount, currency, reference, className }: {
  hotelName: string; amount?: number; currency?: string; reference?: string; className?: string
}) {
  const rows: [string, string, boolean][] = [
    ['Bank', SAMPLE_BANK_ACCOUNT.bank, false],
    ['Account name', hotelName, false],
    ['Account number', SAMPLE_BANK_ACCOUNT.accountNumber, true],
    ...(amount != null && currency ? [['Amount', moneyExact(amount, currency), false] as [string, string, boolean]] : []),
    ...(reference ? [['Payment reference', reference, true] as [string, string, boolean]] : []),
  ]
  return (
    <div className={cn('space-y-3 rounded-2xl border border-border bg-surface-2 p-4', className)}>
      <p className="flex items-center gap-2 text-sm font-semibold text-strong"><Landmark className="size-4 text-primary" /> Transfer to</p>
      <dl className="grid gap-2 text-sm">
        {rows.map(([label, value, copy]) => (
          <div key={label} className="flex items-center justify-between gap-3">
            <dt className="text-muted">{label}</dt>
            <dd className="flex items-center gap-1.5 text-right font-semibold text-strong">
              <span className={copy ? 'font-mono' : undefined}>{value}</span>
              {copy && <CopyButton value={value} label={label} />}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-subtle">Sample account details for testing: no real money should be sent.</p>
    </div>
  )
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" aria-label={`Copy ${label.toLowerCase()}`}
      onClick={() => { void navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }) }}
      className="grid size-7 place-items-center rounded-lg text-muted hover:bg-hover hover:text-strong">
      {done ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
    </button>
  )
}
