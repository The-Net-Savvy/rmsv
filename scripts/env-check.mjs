#!/usr/bin/env node
/**
 * Stage 16: is every environment running what this checkout expects?
 *
 *   npm run env:check                         every environment file found (see below)
 *   npm run env:check -- --only test          one of them
 *   npm run env:check -- --url staging=https://<ref>.supabase.co --key staging=<anon key>
 *   npm run env:check -- --warn               report, but exit 0 (for CI notes)
 *
 * For each environment it calls GET <project>/functions/v1/server/health and compares:
 *   • the Edge Function version   with VERSION in supabase/functions/server/index.ts
 *   • the newest applied migration with the newest file in supabase/migrations/
 * It also warns when the scheduled jobs (Stage 18.14) stopped, or are off in production,
 * and says which side is behind: the project (deploy to it) or your checkout (pull).
 *
 * Environment files (gitignored; each holds that project's VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY):
 *   .env.local              → "local"       (or whatever project your dev server uses)
 *   .env.test.local         → "test"        the disposable test project
 *   .env.production.local   → "production"
 * Only public values are read (the URL and the publishable anon key); nothing is written anywhere.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const values = (name) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]] : []))

// --- what this checkout expects -------------------------------------------------------------------
const migrationFiles = readdirSync(join(root, 'supabase/migrations')).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort()
const expected = {
  migration: migrationFiles.at(-1)?.slice(0, 14) ?? null,
  migrations: migrationFiles.length,
  version: /export const VERSION = '([^']+)'/.exec(readFileSync(join(root, 'supabase/functions/server/index.ts'), 'utf8'))?.[1] ?? null,
}

// --- which environments ---------------------------------------------------------------------------
function readEnvFile(file) {
  const out = {}
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return out
}
const FILES = [['local', '.env.local'], ['test', '.env.test.local'], ['production', '.env.production.local']]
const envs = new Map()
for (const [name, file] of FILES) {
  const path = join(root, file)
  if (!existsSync(path)) continue
  const e = readEnvFile(path)
  if (e.VITE_SUPABASE_URL) envs.set(name, { url: e.VITE_SUPABASE_URL, key: e.VITE_SUPABASE_ANON_KEY ?? '', from: file })
}
for (const pair of values('url')) {
  const [name, url] = pair.split(/=(.*)/s)
  if (name && url) envs.set(name, { url, key: envs.get(name)?.key ?? '', from: '--url' })
}
for (const pair of values('key')) {
  const [name, key] = pair.split(/=(.*)/s)
  if (envs.has(name)) envs.get(name).key = key
}
const only = values('only')
if (only.length) for (const name of [...envs.keys()]) if (!only.includes(name)) envs.delete(name)

console.log(`This checkout expects: function ${expected.version}, migration ${expected.migration} (${expected.migrations} files)\n`)
if (envs.size === 0) {
  console.log('No environments to check. Add .env.local / .env.test.local / .env.production.local with VITE_SUPABASE_URL')
  console.log('and VITE_SUPABASE_ANON_KEY, or pass --url name=https://<ref>.supabase.co --key name=<anon key>.')
  process.exit(flag('warn') ? 0 : 1)
}

// --- ask each one ---------------------------------------------------------------------------------
/** Compare two dotted versions: <0 a is older. */
const cmpVersion = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

async function health(env) {
  const url = `${env.url.replace(/\/+$/, '')}/functions/v1/server/health`
  const headers = env.key ? { apikey: env.key, Authorization: `Bearer ${env.key}` } : {}
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
    const body = await res.json().catch(() => null)
    if (!body || typeof body !== 'object') return { error: `HTTP ${res.status}: not the Roomsville API (is the function deployed?)` }
    if (res.status === 404 || body.error) return { error: `HTTP ${res.status}: ${body.error ?? body.message ?? 'no /health'} (is the "server" function deployed?)` }
    return { body, status: res.status }
  } catch (err) {
    return { error: err.name === 'TimeoutError' ? 'no answer within 10 s' : `unreachable (${err.cause?.code ?? err.message})` }
  }
}

let problems = 0
const rows = []
for (const [name, env] of envs) {
  const r = await health(env)
  const notes = []
  if (r.error) {
    notes.push(r.error)
    problems++
    rows.push({ name, host: new URL(env.url).host, fn: '—', migration: '—', notes })
    continue
  }
  const b = r.body
  if (b.status !== 'ok') notes.push(`API says ${b.status} (database ${b.database})`)
  if (!b.version) notes.push('function reports no version')
  else if (expected.version && b.version !== expected.version) {
    notes.push(cmpVersion(b.version, expected.version) < 0
      ? `function is behind (${b.version}): deploy it (supabase functions deploy server)`
      : `function is newer (${b.version}) than this checkout: pull`)
  }
  if (b.migration === undefined || b.migration === null) {
    notes.push('migration unknown: the database predates Stage 16 (deployment_info missing), push the migrations')
  } else if (expected.migration && b.migration !== expected.migration) {
    notes.push(b.migration < expected.migration
      ? `database is behind (${b.migration}): supabase db push`
      : `database has a newer migration (${b.migration}) than this checkout: pull`)
  } else if (typeof b.migrations === 'number' && b.migrations !== expected.migrations) {
    notes.push(`same newest migration but ${b.migrations} applied vs ${expected.migrations} files: run supabase migration list`)
  }
  // Stage 18.14: the timer behind trial emails, removals and retries.
  if (b.jobs === 'late') notes.push('scheduled jobs have not finished for 45 minutes: see job_runs (docs/DEPLOYMENT.md 3.10)')
  if (b.jobs === 'off' && name === 'production') notes.push('scheduled jobs are off: switch them on (docs/DEPLOYMENT.md 3.10)')
  if (notes.length) problems++
  rows.push({ name, host: new URL(env.url).host, fn: b.version ?? '?', migration: b.migration ?? '?', notes })
}

// --- report ---------------------------------------------------------------------------------------
const pad = (s, n) => String(s).padEnd(n)
const w = { name: Math.max(11, ...rows.map((r) => r.name.length)) + 2, host: Math.max(4, ...rows.map((r) => r.host.length)) + 2 }
console.log(pad('environment', w.name) + pad('host', w.host) + pad('function', 10) + pad('migration', 16) + 'result')
for (const r of rows) {
  console.log(pad(r.name, w.name) + pad(r.host, w.host) + pad(r.fn, 10) + pad(r.migration, 16) + (r.notes.length ? `✗ ${r.notes[0]}` : '✓ up to date'))
  for (const n of r.notes.slice(1)) console.log(' '.repeat(w.name + w.host + 26) + `✗ ${n}`)
}
console.log(problems ? `\n${problems} of ${rows.length} environment(s) need attention.` : `\nAll ${rows.length} environment(s) match this checkout.`)
process.exit(problems && !flag('warn') ? 1 : 0)
