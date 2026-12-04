/**
 * The client's only snake_case ⇄ camelCase converter (the server has its own copy in the Edge Function).
 * The API already answers in camelCase; this is for the few places the browser talks to Supabase
 * directly, such as auth user metadata, which the sign-up trigger reads as snake_case.
 */
const toCamel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

function convertKeys(value: unknown, fn: (k: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => convertKeys(v, fn))
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [fn(k), convertKeys(v, fn)]))
  }
  return value
}
export const keysToCamel = <T,>(value: unknown) => convertKeys(value, toCamel) as T
export const keysToSnake = <T,>(value: unknown) => convertKeys(value, toSnake) as T
