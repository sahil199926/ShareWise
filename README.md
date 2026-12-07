# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

# ShareWise

## Public rollout and tenant isolation

Karja Tracker uses Firebase Authentication for Google sign-in, session
persistence, and logout. Supabase Auth is not used. Supabase verifies the
Firebase ID token as a third-party JWT and uses its signed `sub` and verified
email claims for database authorization. The browser never supplies a trusted
email.

Deploy in this order so the frontend never reaches an old permissive schema:

1. Apply `supabase/schema.sql` for a new database, then apply every file in
   `supabase/migrations` in filename order. Existing databases should apply
   only the migrations they have not already recorded.
2. In Firebase Authentication, enable Google and add the local and production
   domains as authorized domains. Add the `VITE_FIREBASE_*` web-app values to
   the frontend environment.
3. In Supabase Auth → Third-Party Auth, add the Firebase project `karja-app`.
   The same setting is declared in `supabase/config.toml` for CLI deployments.
4. Verify a legacy member, a new group owner, an invited member, and a user who
   belongs to two groups before deploying the frontend.

Every tenant RPC accepts a `group_id`, but that value is only a selector. The
database resolves the caller from the verified Firebase JWT `sub` and verifies
an active `group_members` row before reading or changing anything. A caller
cannot gain access by supplying another group's UUID. Financial writes are
available only through guarded database functions; direct debt inserts,
updates, and deletes are revoked.

Groups allow three creations per account per rolling 24 hours. Plan limits come
from `subscription_plans` and are enforced in the database. The launched Free
plan permits 1 created group, 2 joined groups, 3 people per group, 1 month of
history, and 30 new debt records per month. The other plan values are read from
the same table. Billing writes `user_subscriptions` through a trusted server;
the browser cannot activate paid access.

## Razorpay subscriptions

### Sign-in

Karja Tracker accepts verified Google sign-in only. The former reviewer
email/password path was removed from the UI and billing server, and
`supabase/migrations/20261016234500_google_only_sign_in.sql` restores the
database's Google-only Firebase JWT policy. Disable Firebase Email/Password in
the Firebase console as well. The isolated reviewer demo data may remain in the
database, but the former password account cannot use it to sign in.

The app shows all four active plans before a new group owner creates a group.
Group admins can also change plans from Profile. The most recently added or
promoted admin controls each group's shared limits; if no admin remains, the
owner controls them. Removing or demoting the current admin restores control
to the previous latest admin. Paid plans use Razorpay
Subscriptions with automatic monthly or yearly renewal. A plan change charges
the full new price immediately; after the first charge is confirmed, the old
Razorpay subscription is cancelled and the new plan becomes active. The old
period is not credited.

1. Apply `supabase/migrations/20261016150000_razorpay_subscriptions.sql` after
   the preceding subscription migrations.
2. Create six Razorpay plans: Basic, Advanced, and Pro, each monthly and yearly.
   Their INR amounts must match `subscription_plans`. Set the six
   `RAZORPAY_PLAN_*` IDs in the server environment, along with
   `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `FIREBASE_PROJECT_ID`,
   `SUPABASE_URL`, and `SUPABASE_SECRET_KEY`. See `.env.example`.
3. Set `RAZORPAY_WEBHOOK_SECRET` and configure Razorpay to POST to
   `https://YOUR_APP_DOMAIN/api/billing-webhook`. Subscribe to
   `subscription.activated`, `subscription.charged`, `subscription.pending`,
   `subscription.halted`, `subscription.paused`, `subscription.resumed`,
   `subscription.updated`, `subscription.authenticated`,
   `subscription.cancelled`, and `subscription.completed`.
   The endpoint verifies the webhook signature against the raw request body.
4. Test first purchase, automatic renewal, immediate upgrade, cancelled
   checkout, failed charge, and webhook retries with Razorpay Test Mode before
   switching to Live Mode keys and plan IDs. Set
   `RAZORPAY_BILLING_ENABLED=true` only after the Live webhook is configured,
   the website is approved by Razorpay, and the production endpoint has been
   verified. Until then paid checkout returns 503; Free onboarding remains
   available.

Razorpay requires a finite `total_count`; this integration creates 120 monthly
or 10 yearly cycles (10 years). Subscription completion after that time needs a
new checkout. Keep the Supabase secret key and Razorpay key secret server-only.

## Admin debt cleanup

Apply `supabase/migrations/20261207190000_admin_debt_cleanup.sql` before
deploying the updated debt screen. If cleanup was already installed, also apply
`supabase/migrations/20261207210000_debt_cleanup_firebase_permissions.sql`
to repair its function grants. Firebase sessions use the database's `anon`
role; both cleanup RPCs still require a verified Google identity and active
owner/admin membership. The internal planner and direct debt writes stay
private. Group owners and admins can click anywhere in an open debt card's
content to toggle its selection. Selecting debts reveals a floating **Clean up**
button at the bottom left; choosing it opens the results preview. Card action
buttons retain their own behavior. Admins can select 2–100 open debts, including
selections across pages.
The person dropdown limits the selectable debts; choose **Everyone** to include
all sides of a payment cycle. Changing person, date range, status, or group
clears the selection. Waiting and closed debts are excluded.

The server calculates balances in integer paise, cancels amounts owed back,
and suggests direct payments between the remaining payers and receivers.
It prefers equal opposing balances before matching larger balances; this is
a deterministic simplification, not a guarantee of the global minimum number
of payments. A replacement is offered only when it does not increase the
number of debts and reduces the count or total money sent.

Nothing changes until the admin reviews the preview, ticks the confirmation,
and accepts. The database locks the originals, rejects stale previews,
creates replacement open debts, deletes only the selected originals, and
records their complete details in one audit event, all in one transaction.
A fully balanced selection produces no replacement debts. Every person's net
balance is preserved and no money is transferred. Replacement debts share a
cleanup batch ID and note; cleanup does not consume new spending capacity.
Normal membership and subscription access checks still apply.

The integration tests run the actual cleanup migration in an isolated
PostgreSQL runtime, with no production credentials:

```bash
npm install --prefix /tmp/karja-cleanup-tests --no-audit --no-fund @electric-sql/pglite@0.6.2
PGLITE_MODULE=/tmp/karja-cleanup-tests/node_modules/@electric-sql/pglite/dist/index.js node --test supabase/tests/admin-debt-cleanup.mjs
```

## Daily open-payment reminders

Karja Tracker includes a Supabase Edge Function that emails at most one daily
digest to each person who has at least one debt with `status = 'open'`. It uses
Resend and runs at 9:00 AM India time through Supabase Cron.

1. Apply the schema and tenant migration described above.
2. Link the local project and deploy the function:

   ```bash
   supabase link --project-ref YOUR_PROJECT_REF
   supabase functions deploy daily-debt-reminder
   ```

3. Add these Edge Function secrets in Supabase Dashboard → Edge Functions →
   Secrets:

   ```text
   RESEND_API_KEY=re_...
   MAIL_FROM=reminders@your-verified-domain.com
   REMINDER_TIME_ZONE=Asia/Kolkata
   ```

   `REMINDER_TIME_ZONE` is optional and defaults to `Asia/Kolkata`. The Resend
   sender domain used by `MAIL_FROM` must be verified. Reminder payment links
   use `https://dashboard.karja-tracker.com`, set in
   `supabase/functions/daily-debt-reminder/reminder-message.ts`.

4. In `supabase/daily-reminder-cron.sql`, replace the project URL and Supabase
   secret key placeholders, then run that file once in the SQL editor. Use a
   named secret key dedicated to this cron job when possible.

   The included schedule is `30 3 * * *`, which is 9:00 AM in India.
   Supabase Cron evaluates this expression in UTC. The
   `20261026120000_single_daily_reminder.sql` migration also changes an
   already-installed job to this schedule.

The function records each attempt in `daily_reminder_deliveries` and uses a
Resend idempotency key, so retries do not send the same user's digest twice on
the same day. Debts in `close_requested` or `closed` are intentionally excluded.

## Expense history

The **Expense history** action on the Debts page opens a searchable, paginated
history for group members. New shared expenses retain the bill total, description,
date, split method, every participant’s payment and share, and the original
settlement transfers. These records survive debt closure, editing, deletion, and
cleanup. Group subscription access and history limits still apply.

Apply `supabase/migrations/20261207200000_expense_history.sql` before deploying
the updated expense form. It creates the secured history table and RPCs and
backfills available older expense batches, including originals retained in debt
cleanup audit events. Older data only contains transfers; missing bill totals and
individual payments/shares cannot be recovered. Imports and older app versions
continue to retain their available transfer breakdowns.

The migration can be tested without a live database using PGlite:

```bash
PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node --test supabase/tests/expense-history.mjs
```

## Google Sheet debt import

The Debts page includes a legacy-group-admin-only **Sync with sheet** flow. It reads a
selected tab, validates the `TOTAL`, `GIVEN`, and `pending` rows, matches sheet
names to people, previews the resulting debts, and creates them only after
approval. Each tab can be imported once.

1. Apply the schema and tenant migration described above.
2. Paste `google-apps-script/Code.gs` into the Apps Script project attached to
   the expense workbook.
3. In Apps Script project settings, add a Script Property named
   `SHEET_SYNC_SECRET` with a long random value.
4. Deploy the script as a Web App that executes as the owner and copy its `/exec`
   URL.
5. Add the server-only variables from `.env.example` to `.env` locally and to
   the Vercel project environment. `SHEET_SYNC_SECRET` must match the Script
   Property. Do not prefix these variables with `VITE_`.

The Apps Script endpoint is read-only. It lists tab metadata and reads only the
selected tab, with a limit of 500 rows and 100 columns per tab.
