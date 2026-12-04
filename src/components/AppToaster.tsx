import { Toaster } from 'sonner'
import { useTheme } from '../lib/theme'

/** Sonner host styled with theme tokens; each toast's accent colour comes from --toast-color (lib/toast.ts). */
export function AppToaster() {
  const theme = useTheme()
  return (
    <Toaster
      theme={theme}
      position="top-right"
      gap={10}
      offset={20}
      mobileOffset={16}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: 'app-toast group flex w-full items-start gap-3 rounded-2xl border border-border bg-surface p-4 pl-5 text-sm text-text shadow-soft',
          title: 'font-semibold text-strong',
          description: 'mt-0.5 text-muted',
          icon: 'mt-0.5 shrink-0 text-[var(--toast-color)]',
          closeButton: 'order-last ml-auto grid size-6 shrink-0 place-items-center rounded-lg text-subtle transition hover:bg-hover hover:text-strong',
          actionButton: 'rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-white',
        },
      }}
    />
  )
}
