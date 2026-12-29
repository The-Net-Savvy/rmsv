import { privateViewOf } from '../../lib/private-view'
import { cn } from '../../lib/utils'

/** At the bottom of every page of a hotel seen through its private link: who made it, and that what it shows is an example. */
export function PrivateNotice({ slug, name, className }: { slug: string; name: string; className?: string }) {
  const view = privateViewOf(slug)
  if (!view) return null
  return (
    <p role="note" aria-label="Private view" className={cn('text-center text-sm text-muted', className)}>
      {view.awaitingOwner
        ? <>Roomsville made this demo site for {name}. Rooms, prices, photos and texts are examples.</>
        : <>{name} is getting this site ready. Rooms, prices and photos may still change, and booking opens when it goes live.</>}
    </p>
  )
}
