// Runs the real migration inside an isolated, in-memory PostgreSQL database.
// PGLITE_MODULE may point to a temporary installation; no live credentials used.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { before, after, beforeEach, test } from 'node:test'

const { PGlite } = await import(
  process.env.PGLITE_MODULE || '@electric-sql/pglite'
)
const db = new PGlite()
const group = '10000000-0000-0000-0000-000000000001'
const otherGroup = '10000000-0000-0000-0000-000000000002'
const person = (n) => `20000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const migration = new URL(
  '../migrations/20261207190000_admin_debt_cleanup.sql',
  import.meta.url,
)
const permissionsMigration = new URL(
  '../migrations/20261207210000_debt_cleanup_firebase_permissions.sql',
  import.meta.url,
)

const signIn = async (n, claims = {}) => {
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      iss: 'https://securetoken.google.com/karja-app',
      aud: 'karja-app',
      sub: `firebase-user-${n}`,
      email: `person${n}@example.com`,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
      ...claims,
    }),
  ])
}

const existingFunction = async (filename, name) => {
  const sql = await readFile(
    new URL(`../migrations/${filename}`, import.meta.url),
    'utf8',
  )
  const start = sql.indexOf(`create or replace function public.${name}(`)
  assert.ok(start >= 0, `${name} must exist in the real migration`)
  return sql.slice(start, sql.indexOf('$$;', start) + 3)
}

before(async () => {
  await db.exec(`
    create role anon; create role authenticated;
    create table app_users (id uuid primary key, name text, email text, firebase_uid text, archived_at timestamptz);
    create table group_members (
      id uuid primary key default gen_random_uuid(), group_id uuid, user_id uuid,
      role text, status text, archived_at timestamptz, display_name text,
      unique(group_id, user_id)
    );
    create table audit_events (
      id bigint generated always as identity primary key, group_id uuid,
      actor_user_id uuid, event_type text, entity_type text, entity_id text,
      metadata jsonb, created_at timestamptz default now()
    );
    create schema auth;
    -- Simulate the verified JWT claims supplied by the gateway. Identity and
    -- membership checks below are the actual production SQL functions.
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
    create function account_subscription_access_allowed(uuid) returns boolean language sql stable as
      $$ select coalesce(current_setting('test.access', true), 'true') = 'true' $$;
    create function group_subscription_history_start(uuid) returns timestamptz language sql stable as
      $$ select now() - interval '1 year' $$;
  `)
  const schema = await readFile(
    new URL('../schema.sql', import.meta.url),
    'utf8',
  )
  const start = schema.indexOf('create table if not exists public.debts (')
  await db.exec(schema.slice(start, schema.indexOf('\n);', start) + 3))
  await db.exec(`alter table debts add column group_id uuid`)
  for (const [filename, name] of [
    ['20261016234500_google_only_sign_in.sql', 'is_trusted_firebase_user'],
    ['20261015210000_firebase_direct_auth.sql', 'current_app_user_id'],
    [
      '20261016120000_subscription_billing_and_group_control.sql',
      'assert_group_member',
    ],
    ['20261015110000_multitenant_security.sql', 'assert_debt_people_in_group'],
    ['20261015110000_multitenant_security.sql', 'record_audit_event'],
  ])
    await db.exec(await existingFunction(filename, name))
  await db.exec(await readFile(migration, 'utf8'))
  await db.exec(await readFile(permissionsMigration, 'utf8'))
  // Test callers can only reach the two exposed RPCs, exactly as in production.
  await db.exec(
    `revoke all on all tables in schema public from public, anon, authenticated`,
  )
  for (const signature of [
    'is_trusted_firebase_user()',
    'current_app_user_id()',
    'assert_group_member(uuid, text[])',
    'assert_debt_people_in_group(uuid, uuid, uuid)',
    'record_audit_event(uuid, text, text, text, jsonb)',
  ]) {
    await db.exec(
      `revoke all on function public.${signature} from public, anon, authenticated`,
    )
  }
})

after(async () => {
  await db.close()
})

beforeEach(async () => {
  await db.exec(`reset role; truncate debts, app_users, group_members, audit_events;
    select set_config('test.access', 'true', false);`)
  await signIn(1)
  for (let n = 1; n <= 8; n++) {
    await db.query(
      'insert into app_users (id, name, email, firebase_uid) values ($1, $2, $3, $4)',
      [
        person(n),
        `Person ${n}`,
        `person${n}@example.com`,
        `firebase-user-${n}`,
      ],
    )
    await db.query(
      `insert into group_members (group_id, user_id, role, status) values ($1,$2,$3,'active')`,
      [group, person(n), n === 1 ? 'admin' : 'member'],
    )
  }
})

const add = async (from, to, amount, options = {}) => {
  const { rows } = await db.query(
    `insert into debts
    (group_id, debtor_id, creditor_id, amount, status, note, expense_date, created_by_email, created_by_name)
    values ($1,$2,$3,$4,$5,$6,'2026-12-01','admin@example.com','Admin') returning id`,
    [
      options.groupId || group,
      person(from),
      person(to),
      amount,
      options.status || 'open',
      options.note || 'Original dinner note',
    ],
  )
  return rows[0].id
}
const preview = async (ids, groupId = group) =>
  (
    await db.query('select preview_group_debt_cleanup($1,$2) as plan', [
      groupId,
      ids,
    ])
  ).rows[0].plan
const apply = async (ids, plan, groupId = group) =>
  (
    await db.query('select apply_group_debt_cleanup($1,$2,$3) as result', [
      groupId,
      ids,
      plan.token,
    ])
  ).rows[0].result
const amounts = (plan) =>
  plan.suggestions.map((s) => [s.debtorId, s.creditorId, Number(s.amount)])
const rows = async () =>
  (await db.query('select * from debts order by id')).rows

test('opposite debts 500 and 400 become one 100 debt', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const original = await rows()
  const plan = await preview(ids)
  assert.deepEqual(amounts(plan), [[person(1), person(2), 100]])
  assert.equal(plan.canApply, true)
  assert.equal(Number(plan.originalTotal), 900)
  assert.equal(Number(plan.suggestedTotal), 100)
  assert.deepEqual(await rows(), original, 'preview never writes')
})

test('three-person example becomes C → B 100; A is settled', async () => {
  const ids = [await add(1, 2, 500), await add(2, 3, 400), await add(3, 1, 500)]
  const plan = await preview(ids)
  assert.deepEqual(amounts(plan), [[person(3), person(2), 100]])
  assert.equal(
    Number(plan.balances.find((p) => p.personId === person(1)).netAmount),
    0,
  )
})

test('equal cycle cancels completely and saves an audit of deleted originals', async () => {
  const ids = [await add(1, 2, 500), await add(2, 3, 500), await add(3, 1, 500)]
  const plan = await preview(ids)
  assert.equal(plan.suggestedCount, 0)
  const result = await apply(ids, plan)
  assert.equal(result.removedCount, 3)
  assert.equal(result.createdCount, 0)
  assert.equal((await rows()).length, 0)
  const audit = (await db.query('select * from audit_events')).rows[0]
  assert.equal(audit.event_type, 'debts.simplified')
  assert.equal(audit.metadata.originals.length, 3)
  assert.equal(audit.metadata.originals[0].note, 'Original dinner note')
  assert.equal(audit.metadata.originals[0].expense_date, '2026-12-01')
})

test('merges duplicates and preserves fractional paise exactly', async () => {
  const ids = [
    await add(1, 2, 758.25),
    await add(1, 2, 236),
    await add(2, 1, 166.67),
    await add(1, 2, 199),
  ]
  const plan = await preview(ids)
  assert.deepEqual(amounts(plan), [[person(1), person(2), 1026.58]])
  assert.equal((await apply(ids, plan)).createdCount, 1)
  const saved = await rows()
  assert.equal(saved[0].amount, '1026.58')
  assert.match(saved[0].note, /Debt cleanup.*replaces 4 selected debts/)
  assert.equal(saved[0].status, 'open')
  assert.equal(saved[0].created_by_email, 'person1@example.com')
})

test('keeps unselected, waiting, closed and other-group debts unchanged', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  await add(1, 3, 17)
  await add(1, 4, 18, { status: 'close_requested' })
  await add(1, 5, 19, { status: 'closed' })
  await add(1, 6, 20, { groupId: otherGroup })
  const unselected = (await rows()).filter((row) => !ids.includes(row.id))
  await apply(ids, await preview(ids))
  assert.deepEqual(
    (await rows()).filter((row) => unselected.some((old) => old.id === row.id)),
    unselected,
  )
})

test('rejects one, duplicate, null, missing, and over-limit selections', async () => {
  const id = await add(1, 2, 500)
  for (const ids of [
    [],
    [id],
    [id, id],
    [id, null],
    null,
    Array.from({ length: 101 }, (_, n) => person(n + 1)),
  ]) {
    await assert.rejects(preview(ids), /Select between 2 and 100/)
  }
  await assert.rejects(
    preview([id, person(8)]),
    /changed or are no longer available/,
  )
})

test('rejects foreign-group, waiting, closed, old, and archived-member debts', async () => {
  const id = await add(1, 2, 500)
  for (const options of [
    { groupId: otherGroup },
    { status: 'close_requested' },
    { status: 'closed' },
  ]) {
    await assert.rejects(
      preview([id, await add(2, 1, 400, options)]),
      /changed or are no longer available/,
    )
  }
  const old = await add(2, 1, 400)
  await db.query(
    "update debts set created_at = now() - interval '2 years' where id = $1",
    [old],
  )
  await assert.rejects(preview([id, old]), /changed or are no longer available/)
  const archived = await add(3, 1, 400)
  await db.query(
    'update group_members set archived_at = now() where user_id = $1',
    [person(3)],
  )
  await assert.rejects(
    preview([id, archived]),
    /changed or are no longer available/,
  )
})

test('regular Firebase members cannot preview or apply through either database role', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const plan = await preview(ids)
  await signIn(2)
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(preview(ids), /do not have permission/)
    await assert.rejects(apply(ids, plan), /do not have permission/)
    await db.exec('reset role')
  }
})

test('owners and admins can use RPCs, and outsiders cannot select another group', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  await db.exec('set role authenticated')
  const plan = await preview(ids)
  await assert.rejects(preview(ids, otherGroup), /not a member/)
  await db.exec('reset role')
  await db.query("update group_members set role = 'owner' where user_id = $1", [
    person(1),
  ])
  await db.exec('set role authenticated')
  await apply(ids, plan)
})

test('Firebase admins can preview and apply while PostgREST uses the anon role', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  await db.exec('set role anon')
  const plan = await preview(ids)
  assert.deepEqual(amounts(plan), [[person(1), person(2), 100]])
  await assert.rejects(preview(ids, otherGroup), /not a member/)
  assert.equal((await apply(ids, plan)).createdCount, 1)
  await assert.rejects(db.query('select * from debts'), /permission denied/)
  await assert.rejects(
    db.query("select plan_debt_cleanup('[]'::jsonb)"),
    /permission denied/,
  )
})

test('missing or untrusted Firebase identities cannot preview or apply as anon', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const plan = await preview(ids)
  for (const invalidClaims of [
    null,
    { iss: 'https://untrusted.example' },
    { aud: 'different-app' },
    { email_verified: false },
    { firebase: { sign_in_provider: 'password' } },
    { sub: 'unknown-user' },
  ]) {
    if (invalidClaims === null)
      await db.exec("select set_config('request.jwt.claims', '{}', false)")
    else await signIn(1, invalidClaims)
    await db.exec('set role anon')
    await assert.rejects(preview(ids), /Sign in with Google/)
    await assert.rejects(apply(ids, plan), /Sign in with Google/)
    await db.exec('reset role')
  }
})

test('repair migration fixes an already-installed authenticated-only grant and is repeatable', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  await db.exec(`revoke execute on function preview_group_debt_cleanup(uuid, uuid[]) from anon;
    revoke execute on function apply_group_debt_cleanup(uuid, uuid[], text) from anon;
    set role anon;`)
  await assert.rejects(
    preview(ids),
    /permission denied for function preview_group_debt_cleanup/,
  )
  await db.exec('reset role')
  const repair = await readFile(permissionsMigration, 'utf8')
  await db.exec(repair)
  await db.exec(repair)
  await db.exec('set role anon')
  const plan = await preview(ids)
  assert.equal((await apply(ids, plan)).createdCount, 1)
})

test('a stale preview or forged token cannot replace debts', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const plan = await preview(ids)
  await assert.rejects(
    apply(ids, { ...plan, token: 'forged' }),
    /changed since the preview/,
  )
  await db.query('update debts set amount = 600 where id = $1', [ids[0]])
  const before = await rows()
  await assert.rejects(apply(ids, plan), /changed since the preview/)
  assert.deepEqual(await rows(), before)
  assert.equal(
    (await db.query('select count(*) from audit_events')).rows[0].count,
    0,
  )
})

test('a status change or deletion after preview also rejects replacement', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const plan = await preview(ids)
  await db.query("update debts set status = 'close_requested' where id = $1", [
    ids[0],
  ])
  await assert.rejects(apply(ids, plan), /changed or are no longer available/)
  await db.query('delete from debts where id = $1', [ids[0]])
  await assert.rejects(apply(ids, plan), /changed or are no longer available/)
})

test('accepting a plan twice cannot duplicate replacements', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const plan = await preview(ids)
  await apply(ids, plan)
  const after = await rows()
  await assert.rejects(apply(ids, plan), /changed or are no longer available/)
  assert.deepEqual(await rows(), after)
})

test('an error after deletion rolls back both originals and replacement inserts', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const plan = await preview(ids)
  const before = await rows()
  await db.exec(`create function reject_test_audit() returns trigger language plpgsql as
    $$ begin raise exception 'Simulated audit failure'; end; $$;
    create trigger test_audit_failure before insert on audit_events for each row execute function reject_test_audit();`)
  try {
    await assert.rejects(apply(ids, plan), /Simulated audit failure/)
    assert.deepEqual(await rows(), before)
  } finally {
    await db.exec(
      'drop trigger test_audit_failure on audit_events; drop function reject_test_audit()',
    )
  }
})

test('already simple debts cannot be destructively replaced', async () => {
  const ids = [await add(1, 2, 500), await add(1, 3, 400)]
  const plan = await preview(ids)
  assert.equal(plan.canApply, false)
  await assert.rejects(apply(ids, plan), /cannot be reduced further/)
  assert.equal((await rows()).length, 2)
})

test('subscription access remains enforced for financial writes', async () => {
  const ids = [await add(1, 2, 500), await add(2, 1, 400)]
  const plan = await preview(ids)
  await db.exec("select set_config('test.access', 'false', false)")
  await assert.rejects(apply(ids, plan), /paid subscription has expired/)
})

test('accepts 100 selected debts and rejects non-finite stored amounts', async () => {
  const ids = []
  for (let n = 0; n < 100; n++) ids.push(await add(1, 2, 0.01))
  const plan = await preview(ids)
  assert.deepEqual(amounts(plan), [[person(1), person(2), 1]])
  await db.query("update debts set amount = 'NaN' where id = $1", [ids[0]])
  await assert.rejects(preview(ids), /invalid amount or person/)
})

test('amount overflow cannot partially save a replacement', async () => {
  const ids = [await add(1, 2, '9999999999.99'), await add(1, 2, 0.01)]
  const plan = await preview(ids)
  const before = await rows()
  await assert.rejects(apply(ids, plan), /numeric field overflow/)
  assert.deepEqual(await rows(), before)
})

test('100 generated graphs preserve every person’s exact balance', async () => {
  let seed = 82147
  const random = (n) => {
    seed = (seed * 48271) % 2147483647
    return seed % n
  }
  for (let example = 0; example < 100; example++) {
    const input = []
    const expected = Array(8).fill(0)
    for (let n = 0; n < 2 + random(99); n++) {
      const from = random(8)
      const to = (from + 1 + random(7)) % 8
      const paise = 1 + random(10000000)
      input.push({
        debtor_id: person(from + 1),
        creditor_id: person(to + 1),
        debtor_name: `Person ${from + 1}`,
        creditor_name: `Person ${to + 1}`,
        amount: paise / 100,
      })
      expected[from] -= paise
      expected[to] += paise
    }
    const plan = (
      await db.query('select plan_debt_cleanup($1::jsonb) as plan', [
        JSON.stringify(input),
      ])
    ).rows[0].plan
    const actual = Array(8).fill(0)
    for (const transfer of plan.suggestions) {
      const from = Number(transfer.debtorId.slice(-12)) - 1
      const to = Number(transfer.creditorId.slice(-12)) - 1
      const paise = Math.round(Number(transfer.amount) * 100)
      assert.ok(paise > 0)
      assert.notEqual(from, to)
      actual[from] -= paise
      actual[to] += paise
    }
    assert.deepEqual(
      actual,
      expected,
      `balances for generated graph ${example}`,
    )
    assert.ok(plan.suggestions.length <= 7)
  }
})
