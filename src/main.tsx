import './lib/private-view' // first: takes a private link's code out of the address before the router reads it
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { customerAuth, staffAuth } from './lib/auth'
import './lib/theme-tokens' // apply the cached brand colours before first render
import { BrandWebsiteProvider } from './lib/site'
import { AppToaster } from './components/AppToaster'
import { SeedLoader } from './components/SeedLoader'
import { SiteGate } from './components/public/SiteGate'
import { queryClient, router } from './router'
import './styles.css'

// Re-run route guards whenever either session changes (sign in / sign out).
// Dashboard data belongs to the staff session, so it is dropped when that session ends.
for (const store of [customerAuth, staffAuth]) {
  let lastUserId = store.user?.id
  store.subscribe(() => {
    if (store.user?.id === lastUserId) return
    lastUserId = store.user?.id
    if (store === staffAuth && !store.user) {
      for (const key of ['rooms', 'bookings', 'guests']) queryClient.removeQueries({ queryKey: [key] })
    }
    router.invalidate()
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrandWebsiteProvider>
        {/* The booking widget shows a property's state in its own small frame, not as a full page. */}
        {location.pathname === '/widget' ? <RouterProvider router={router} /> : (
          <SiteGate>
            <RouterProvider router={router} />
          </SiteGate>
        )}
      </BrandWebsiteProvider>
      <AppToaster />
      <SeedLoader />
    </QueryClientProvider>
  </StrictMode>,
)
