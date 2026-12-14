# Release checklist

Copy this list into the release pull request (or issue) and tick it as you go. How to do each step is in
[DEPLOYMENT.md](DEPLOYMENT.md). Production steps need the owner's explicit approval, given for this release.

Release: `v_____` · Date: ________ · Owner's approval: ________

## 1. Before: the code

- [ ] `main` has everything for this release, merged with `--no-ff` from reviewed branches; nothing uncommitted.
- [ ] `npm run typecheck` and `npm run build` pass.
- [ ] `npm run db:test` passes, and `npm run db:test -- --url …` against a freshly reset local stack.
- [ ] `npm run pricing:test` and `npm run tenant:test` pass.
- [ ] `npm run functions:check` and `npm run functions:test` pass; `npm run api:test` passes against the local stack.
- [ ] `supabase/POLICIES.md` is current (`npm run db:test -- --policies` leaves no diff).
- [ ] `VERSION` in `supabase/functions/server/index.ts` is bumped if the function changed.
- [ ] Every new migration is a new file (none edited after being pushed), and each Stage 18+ migration has a
      rollback script that was tested up → down → up on the local stack with data.
- [ ] No secrets in the diff: `git diff <last tag>..main` shows no keys, passwords or `.env` files, and
      `src/` imports no service-role key.
- [ ] `lib/site-defaults.ts` matches the CMS seed content if either changed; `pricing.ts` matches Postgres if prices changed.

## 2. Test project

- [ ] `supabase link --project-ref <test ref>` (read the ref it prints).
- [ ] `supabase db push --dry-run`, then `supabase db push --include-all`.
- [ ] `supabase functions deploy server` (or `--use-api`).
- [ ] New server settings set with `supabase secrets set` (the list in DEPLOYMENT.md §3.5).
- [ ] `npm run env:check -- --only test` says up to date.
- [ ] In the browser, on the test web app, in light and dark mode and at 375 px wide:
  - [ ] a guest searches, holds, books (pay at hotel and a Paystack **test** payment) and gets the email or the log;
  - [ ] the manage link from that email opens and cancels the booking;
  - [ ] staff sign in, see the booking, check it in and out;
  - [ ] an owner signs up with an address outside the Supabase team and the confirmation email arrives (DEPLOYMENT.md §3.7);
  - [ ] that owner finishes the setup wizard, submits; the super admin approves it on Platform;
  - [ ] whatever this release changed.
- [ ] Anything that failed is fixed on `main` and the test project redone.

## 3. Production (with the owner's approval)

- [ ] Tag the release: `git tag -a vX.Y.Z -m "…"` and push the tag with `main`.
- [ ] Database backup taken (or point-in-time recovery confirmed) in the Supabase dashboard.
- [ ] `supabase link --project-ref <production ref>` (read the ref it prints).
- [ ] `supabase db push --dry-run` shows only this release's migrations; then `supabase db push --include-all`.
- [ ] `supabase functions deploy server`.
- [ ] Secrets: new ones set; `SEED_ENABLED` is not set; `PAYSTACK_ALLOW_UNVERIFIED_DEV` is not `true`;
      Paystack keys are the ones approved for production (test keys until live payments are approved).
- [ ] Vercel production build deployed from `main`, with the production `VITE_` values (no `VITE_DEMO_*`).
- [ ] Supabase Auth sends through Resend (custom SMTP on, sender on the verified domain, hourly limit raised), and a real
      sign-up and a password reset arrive.
- [ ] Auth URL configuration covers the production addresses (and `https://*.roomsville.com/**` in SaaS mode).

## 4. After

- [ ] `npm run env:check -- --only production` says up to date.
- [ ] `/health` on production answers `ok` with the new version and migration, and `"jobs":"ok"`. First release only: switch
      the scheduled jobs on, after real emails arrive (DEPLOYMENT.md §3.10).
- [ ] Smoke test on production without real money: the home page, a hotel page, staff sign-in, the Platform page,
      and a booking you then cancel.
- [ ] No new errors in the Supabase function logs or the browser console for 15 minutes.
- [ ] Release notes written (what changed, what to watch); the team is told.
- [ ] Switch `supabase link` back to the test project so the next push can't reach production by accident.

## If it goes wrong

- Web app: promote the previous Vercel deployment.
- Function: deploy the previous tag's `supabase/functions/server`.
- Database: run that migration's script from `supabase/rollbacks/`, then
  `supabase migration repair --status reverted <version>`; or fix forward with a new migration.
- Write down what happened and add a check to this list so it can't happen the same way twice.
