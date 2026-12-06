/**
 * Paystack's checkout popup (InlineJS v2), loaded only when a payment is opened with a real key.
 * The server initialises every transaction (amount, currency, reference) and hands the browser an
 * access code; the popup only resumes it. Whatever the popup reports, the booking is confirmed only
 * after the server verifies the payment with Paystack.
 */
const SCRIPT = 'https://js.paystack.co/v2/inline.js'

interface PaystackPopup {
  resumeTransaction(accessCode: string, callbacks?: {
    onSuccess?: (tx: unknown) => void
    onCancel?: () => void
    onError?: (err: { message?: string }) => void
  }): void
}
declare global {
  interface Window { PaystackPop?: new () => PaystackPopup }
}

let loading: Promise<void> | null = null
function loadScript(): Promise<void> {
  if (window.PaystackPop) return Promise.resolve()
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = SCRIPT
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => { loading = null; reject(new Error("Paystack's payment window could not be loaded. Check your connection (or an ad blocker) and try again; nothing was charged.")) }
    document.head.appendChild(s)
  })
  return loading
}

/** Open Paystack's popup for a transaction the server started. Resolves with what the guest did. */
export async function openPaystack(accessCode: string): Promise<'success' | 'closed'> {
  await loadScript()
  if (!window.PaystackPop) throw new Error("Paystack's payment window did not start. Try again; nothing was charged.")
  const popup = new window.PaystackPop()
  return new Promise((resolve, reject) => {
    popup.resumeTransaction(accessCode, {
      onSuccess: () => resolve('success'),
      onCancel: () => resolve('closed'),
      onError: (err) => reject(new Error(err?.message ?? 'Paystack reported an error; nothing was charged.')),
    })
  })
}
