import { Link } from '@tanstack/react-router'
import { Lock } from 'lucide-react'
import { Card } from '../ui'

/** Stands where a feature would be when the plan doesn't include it: what it does, and the way to get it. */
export function UpgradeCard({ title, text, plan = 'Business' }: { title: string; text: string; plan?: string }) {
  return (
    <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
      <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary-soft text-primary"><Lock className="size-5" /></span>
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold text-strong">{title}</h2>
        <p className="mt-0.5 text-sm text-muted">{text} It comes with the {plan} plan.</p>
      </div>
      <Link to="/dashboard/billing" className="inline-flex h-10 shrink-0 items-center justify-center rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">See plans</Link>
    </Card>
  )
}
