# Environments and deployment

Roomsville runs in three places. Each one is a Supabase project (database, auth, storage, the `server`
Edge Function) plus a build of the web app.

| Environment | Supabase | Web app | Who uses it | Real money / email |
| --- | --- | --- | --- | --- |
| **local** | `supabase start` (Docker) | `npm run dev` on port 5173 | you | Paystack test keys or simulated, emails logged |
| **test** | a disposable hosted project | a Vercel preview (or `npm run dev` pointed at it) | the team, QA | Paystack **test** keys, emails logged or to the team |
| **production** | the live project | Vercel production (`roomsville.com`) | guests and hotels | Paystack test keys until launch is approved, Resend on the real domain |

Rules that always hold:

- Credentials live only in gitignored files (`.env.local`, `.env.*.local`, `supabase/functions/.env`) and in
  `supabase secrets` / the Vercel project settings. Only `VITE_` values reach the browser; the service-role
  key, `PAYSTACK_SECRET_KEY` and `RESEND_API_KEY` are server-only and never get a `VITE_` name.
- Nothing goes to **production** (migrations, functions or secrets) without the owner's explicit approval.
  Try every change on local, then on test.
- `SEED_ENABLED=true` and `PAYSTACK_ALLOW_UNVERIFIED_DEV=true` are for local (and, for the seed, test) only.
- With no env vars at all the app still runs in demo mode, so a broken environment file never blocks a page.

## 1. One environment file per environment

The web app reads `.env.local` when you run `npm run dev` or `npm run build`. Keep one file per
environment and copy the one you want over `.env.local` (or pass `--mode`, below).

| File | Holds | Read by |
| --- | --- | --- |
| `.env.local` | the environment your dev server uses right now (usually local) | Vite, `npm run env:check` ("local") |
| `.env.test.local` | the test project | `npm run env:check` ("test"), `vite --mode test` |
| `.env.production.local` | production (public values only) | `npm run env:check` ("production"), `vite build --mode production` |
| `supabase/functions/.env` | server settings for the **local** function | `supabase functions serve` |

Each web file holds the public values from `.env.example`:

```bash
VITE_SUPABASE_URL=https://<project-ref>.supabase.co      # local: http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=<publishable / anon key>         # supabase status -o env, or the dashboard's API settings
VITE_ROOT_DOMAIN=                                       # empty = one site; roomsville.com for the SaaS addresses
VITE_GOOGLE_PLACES_KEY=                                 # optional, restricted by HTTP referrer
```

Vite loads `.env.[mode].local` for `--mode [mode]`, so `npx vite --mode test` runs the app against the test
project without touching `.env.local`. Leave `VITE_DEMO_*` unset for production builds: a production build
against Supabase carries no demo password.

## 2. Local

```bash
supabase start                      # Docker Desktop must be running
supabase db reset                   # migrations + seed.sql
cp supabase/functions/.env.example supabase/functions/.env   # then fill in what you need
supabase functions serve            # keep it running
curl -X POST http://127.0.0.1:54321/functions/v1/server/seed   # demo admin + guest (SEED_ENABLED=true)
supabase status -o env              # API_URL and ANON_KEY for .env.local
npm run dev
```

Checks: `npm run db:test`, `npm run db:test -- --url postgresql://postgres:postgres@127.0.0.1:54322/postgres`,
`npm run api:test`, `npm run functions:check`, `npm run functions:test`, `npm run env:check`.

## 3. A hosted project (test or production)

Do these once per project, in order. Replace `<ref>` with the project ref (the subdomain of its URL).

### 3.1 Link

```bash
supabase login
supabase link --project-ref <ref>          # asks for the database password
supabase migration list                    # local files vs what the project has applied
```

`supabase link` remembers one project per checkout (in `supabase/.temp/`). Run `supabase link` again
before switching between test and production, and read the ref it prints.

### 3.2 The baseline (only for a project that already has the schema)

A brand-new project needs nothing here: `db push` applies everything. A project whose tables were made
before it used these migrations (by hand, or from `supabase/legacy/`) must not run the baseline again.
Tell the CLI the baseline is already there, then push the rest:

```bash
supabase migration repair --status applied 20261204062252   # core_schema: mark it applied, run nothing
supabase migration list                                     # the baseline now shows on both sides
```

`migration repair` only edits the history table; it never runs SQL. Use `--status reverted <version>` after
running a script from `supabase/rollbacks/` (each file says so in its header).

### 3.3 Migrations

```bash
supabase db push --dry-run          # what would run
supabase db push --include-all      # apply every local migration the project hasn't recorded
```

`--include-all` also applies migrations older than the project's newest one (for example a branch merged
late). Never edit a migration that has been pushed: add a new one. Seed data is not pushed (`seed.sql` is
for local and preview databases); production starts empty and the main admin creates the content.

### 3.4 The Edge Function

```bash
supabase functions deploy server            # bundles with Docker
supabase functions deploy server --use-api  # bundles on Supabase's side: use this when Docker isn't running
```

`supabase/config.toml` sets `verify_jwt = false` for `server` (it checks tokens itself), and the deploy
reads it. Bump `VERSION` in `supabase/functions/server/index.ts` with every function change so
`npm run env:check` can tell which version each project runs.

### 3.5 Server settings (secrets)

Server settings are set with `supabase secrets set`, never committed. Put them in a gitignored file and
set them in one go, or one at a time:

```bash
supabase secrets set --env-file ./supabase/.env.secrets.local   # gitignored (.env.*.local); delete it afterwards
supabase secrets set ROOT_DOMAIN=roomsville.com
supabase secrets list                                           # names and hashes, never values
```

| Name | Test | Production |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | the preview URLs | `https://roomsville.com,https://app.roomsville.com` (subdomains of `ROOT_DOMAIN` are allowed anyway) |
| `PUBLIC_SITE_URL` | the test web app | `https://roomsville.com` |
| `ROOT_DOMAIN` | empty, or the test domain | `roomsville.com` (same as `VITE_ROOT_DOMAIN`) |
| `PUBLIC_SUPABASE_URL` | `https://<ref>.supabase.co` | `https://<ref>.supabase.co` |
| `PAYSTACK_SECRET_KEY` | `sk_test_…` | `sk_test_…` until live payments are approved |
| `PAYSTACK_ALLOW_UNVERIFIED_DEV` | `false` | `false` (it is ignored on hosted projects anyway) |
| `RESEND_API_KEY`, `EMAIL_FROM` | optional (empty = emails are logged) | a key and a sender on the verified domain (3.7; sign-up emails are set up separately) |
| `SEED_ENABLED` | `true` only while seeding, then `false` | **never set** |

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided to the function by Supabase.

### 3.6 Auth settings (dashboard → Authentication → URL configuration)

- **Site URL**: the web app (`https://roomsville.com` in production).
- **Redirect URLs**: the web app's `/**`, plus `https://*.roomsville.com/**` once `ROOT_DOMAIN` is set
  (staff on `app.`, guests on each property's address). Keep email confirmation on.

### 3.7 Emails through Resend

Two systems send email, and **both** need Resend before real people can use the project:

| Emails | Sent by | Set in |
| --- | --- | --- |
| Sign-up confirmation, staff invitation, password reset | Supabase Auth | dashboard → Authentication → Emails → SMTP settings |
| Bookings, refunds, trial, demo calls | our Edge Function | `RESEND_API_KEY` and `EMAIL_FROM` (3.5) |

Without the first, Supabase uses its built-in sender: a few emails an hour, and only to members of the Supabase
project's own team. Hotel owners would never get their confirmation link, so they could not sign in.

1. In Resend, add the domain (Domains → Add domain), create the DNS records it shows at the domain's DNS provider,
   and wait for **Verified**. Leave click tracking off: it rewrites the links in confirmation emails.
2. Create two API keys with **Sending access** only, limited to that domain: one for Supabase Auth, one for the Edge
   Function, so either can be replaced on its own. Never commit them or paste them into a chat or ticket.
3. Supabase dashboard → Authentication → Emails → SMTP settings → enable custom SMTP:

   | Field | Value |
   | --- | --- |
   | Sender email | `no-reply@roomsville.com` (any address on the verified domain) |
   | Sender name | `Roomsville` |
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | the first API key |

4. Authentication → Rate limits: check the emails-per-hour limit. Custom SMTP starts low (30); raise it before launch.
5. Set `RESEND_API_KEY` (the second key) and `EMAIL_FROM="Roomsville <no-reply@roomsville.com>"` as in 3.5.
6. Sign up as an owner with an address outside the team and open the link. Resend → Emails shows what was sent.
7. Branded Auth emails: Authentication → Emails → Templates. For each one, paste the HTML from `supabase/templates/`
   and set the subject: Confirm sign up → `confirmation.html` ("Confirm your Roomsville email"), Invite user →
   `invite.html` ("You've been invited to Roomsville"), Reset password → `recovery.html` ("Reset your Roomsville
   password"), Change email address → `email_change.html` ("Confirm your new Roomsville email"), Magic link →
   `magic_link.html` ("Your Roomsville sign-in link"). The booking, trial and demo emails are branded by the Edge Function.

No domain yet? Resend's test sender `onboarding@resend.dev` works, but only to the Resend account's own address.
If sign-ups fail with a mail error, the network may block port 465 (some home and office networks do): use `2587`.
Don't run `supabase config push` to a hosted project: it would put the local auth settings over these.

### 3.8 Web app (Vercel)

`vercel.json` serves `index.html` for every path and caches built assets. In the Vercel project:

- Set the `VITE_` values per environment (Production / Preview) under Settings → Environment Variables.
  Changing one needs a redeploy: Vite bakes them into the build.
- For the SaaS addresses, add `roomsville.com` and `*.roomsville.com` under Settings → Domains (a wildcard
  needs the domain's nameservers on Vercel), and set `VITE_ROOT_DOMAIN=roomsville.com` for Production only.

**A property's own domain** (Scale and Enterprise) is connected by hand. The owner asks on their property page and it appears
in Platform. Then, in this order:

1. Vercel → Settings → Domains: add the domain (and its `www.`, one redirecting to the other). Send the owner the DNS records
   Vercel shows; wait until Vercel says the domain is valid.
2. Supabase → Authentication → URL Configuration → Redirect URLs: add `https://<domain>/**`, or guests can't reset a password
   or confirm an account there.
3. Platform → the property → Connect. The site opens there and the API accepts requests from it within a minute.

To take one off, remove it on the property page, then in Vercel and Supabase.

### 3.9 Check it

```bash
curl https://<ref>.supabase.co/functions/v1/server/health -H "apikey: <anon key>"
# {"status":"ok","version":"0.18.1","database":"ok","migration":"20261211230000","migrations":24}
npm run env:check
```

### 3.10 Scheduled jobs (trial emails, removals, retries)

Every 10 minutes the database asks the Edge Function to send trial reminders, remove trials that ended unsubscribed,
free lapsed holds, and retry refunds and emails. It is off until you switch it on, once per project.

**First finish 3.7 and check that a booking email really arrives.** Without `RESEND_API_KEY` the trial warnings are only
logged, and properties would be removed although their owners never got the email.

In the dashboard's SQL editor:

```sql
-- who is on a trial, and since when it has ended
select name, trial_ends_at, removal_warned_at from organizations where subscription = 'trial' order by trial_ends_at;

select app.configure_jobs('https://<ref>.supabase.co/functions/v1/server');   -- on
select app.configure_jobs(null);                                              -- off
```

There is no secret to set: each call carries a token that works once. An expired trial is never removed less than two
days after its warning email was queued, even if the timer was off for weeks.

Ten minutes later, `/health` should say `"jobs":"ok"`. `late` means no run has finished well for 45 minutes:

```sql
select status, requested_at, finished_at, result, error from job_runs order by requested_at desc limit 10;
select status_code, error_msg, created from net._http_response order by created desc limit 10;   -- what the call got back
```

`npm run env:check` warns about `late` everywhere, and about `off` in production. To try it locally, use
`http://kong:8000/functions/v1/server`, and switch it off before `npm run api:test`.

## 4. Preview branches

Two kinds of preview work together:

- **Vercel previews** build every pushed branch. Point them at the **test** project (Preview environment
  variables), never at production.
- **Supabase branching** (optional, a paid feature; connect the GitHub repository under the project's
  Branching settings) gives a pull request its own database. Each preview branch runs every file in
  `supabase/migrations/` from scratch and then `supabase/seed.sql` (`[db.seed]` in `config.toml`), so it
  starts with the demo hotels. That is why `seed.sql` must stay pure SQL and a no-op when data exists.
  Functions are deployed to the branch too; set its secrets on the branch (they aren't copied from
  production), and create the demo accounts with `POST /server/seed` if `SEED_ENABLED=true` there.
  With the Supabase Vercel integration, each Vercel preview gets that branch's URL and anon key.

Without branching, previews share the test project: push a branch's migrations there before reviewing it,
and remember that every preview then sees them.

## 5. Is everyone up to date? `npm run env:check`

```bash
npm run env:check                      # every .env.local / .env.test.local / .env.production.local found
npm run env:check -- --only production
npm run env:check -- --url test=https://<ref>.supabase.co --key test=<anon key>
```

It calls each project's `/health` and compares the function `VERSION` and the newest applied migration with
this checkout, and says which side is behind:

```
environment  host                   function  migration       result
local        127.0.0.1:54321        0.18.1    20261211230000  ✓ up to date
test         abcd.supabase.co       0.18.1    20261211200000  ✗ database is behind (20261211200000): supabase db push
production   wxyz.supabase.co       0.15.0    —               ✗ function is behind (0.15.0): deploy it …
```

It exits with 1 when something needs attention (`--warn` reports and exits 0). It reads only public values
(the URL and the anon key) and changes nothing. A project from before Stage 16 reports the migration as
unknown until its migrations are pushed.

## 6. Rolling back

- **Web app**: promote the previous deployment in Vercel (instant).
- **Function**: check out the previous release tag and `supabase functions deploy server` again.
- **Database**: each Stage 18+ migration has a script in `supabase/rollbacks/` (run with `psql`, then
  `supabase migration repair --status reverted <version>`). They keep business data; read the header of each
  first. Older migrations have no script: fix forward with a new migration.
