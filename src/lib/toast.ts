import type { CSSProperties, ReactNode } from 'react'
import { toast as sonner, type ExternalToast } from 'sonner'

/**
 * App-wide toasts over Sonner.
 * Each type has a default colour, duration and dismissibility (configurable with
 * configureToasts), and every call can override them. Errors are red, stay 10 seconds
 * and can always be dismissed.
 */

export type ToastKind = 'success' | 'warning' | 'info' | 'error'

export interface ToastTypeConfig {
  /** Any CSS colour; theme tokens recommended, e.g. var(--color-success). */
  color: string
  /** Milliseconds. Infinity keeps it open until dismissed. */
  duration: number
  dismissible: boolean
}

const config: Record<ToastKind, ToastTypeConfig> = {
  success: { color: 'var(--color-success)', duration: 4000, dismissible: true },
  info: { color: 'var(--color-primary)', duration: 4000, dismissible: true },
  warning: { color: 'var(--color-warning)', duration: 6000, dismissible: true },
  error: { color: 'var(--color-danger)', duration: 10_000, dismissible: true },
}

export function configureToasts(kind: ToastKind, patch: Partial<ToastTypeConfig>) {
  config[kind] = { ...config[kind], ...patch }
  // Errors must always be closable by the user.
  if (kind === 'error') config.error.dismissible = true
}
export const toastConfig = (kind: ToastKind): Readonly<ToastTypeConfig> => config[kind]

export type ToastOptions = Omit<ExternalToast, 'duration'> & Partial<ToastTypeConfig>

function show(kind: ToastKind, message: ReactNode, opts: ToastOptions = {}) {
  const { color, duration, dismissible, style, ...rest } = opts
  const c = config[kind]
  const canDismiss = kind === 'error' ? true : dismissible ?? c.dismissible
  return sonner[kind](message, {
    duration: duration ?? c.duration,
    dismissible: canDismiss,
    closeButton: canDismiss,
    ...rest,
    style: { '--toast-color': color ?? c.color, ...style } as CSSProperties,
  })
}

export const toast = {
  success: (message: ReactNode, opts?: ToastOptions) => show('success', message, opts),
  info: (message: ReactNode, opts?: ToastOptions) => show('info', message, opts),
  warning: (message: ReactNode, opts?: ToastOptions) => show('warning', message, opts),
  error: (message: ReactNode, opts?: ToastOptions) => show('error', message, opts),
  /** Error toast from anything thrown: uses the error's own message so the real cause is shown. */
  fromError: (err: unknown, fallback = 'Something went wrong', opts?: ToastOptions) =>
    show('error', err instanceof Error && err.message ? err.message : fallback, opts),
  dismiss: sonner.dismiss,
}
