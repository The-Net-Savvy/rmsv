import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { auth } from './lib/auth'
import './lib/theme-tokens' // apply cached brand colour overrides before first render
import { AppToaster } from './components/AppToaster'
import { SeedLoader } from './components/SeedLoader'
import { queryClient, router } from './router'
import './styles.css'

// Re-run route guards whenever the session changes (sign in / sign out / token refresh).
let lastUserId = auth.user?.id
auth.subscribe(() => {
  if (auth.user?.id !== lastUserId) {
    lastUserId = auth.user?.id
    if (!auth.user) queryClient.clear()
    router.invalidate()
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <AppToaster />
      <SeedLoader />
    </QueryClientProvider>
  </StrictMode>,
)
