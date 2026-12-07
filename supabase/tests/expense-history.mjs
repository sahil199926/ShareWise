// Uses isolated PostgreSQL; no live credentials or production writes.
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
let backfill
const existingFunction = async (filename, name) => {
  const sql = await readFile(
    new URL(`../migrations/${filename}`, import.meta.url),
    'utf8',
  )
  const start = sql.indexOf(`create or replace function public.${name}(`)
  assert.ok(start >= 0)
  return sql.slice(start, sql.indexOf('$$;', start) + 3)
}

before(async () => {
  await db.exec(`
    create role anon; create role authenticated;
    create table groups (id uuid primary key);
    insert into groups values ('${group}'), ('${otherGroup}');
    create table app_users (id uuid primary key, name text, email text);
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
    create function current_app_user_id() returns uuid language sql stable as
      $$ select nullif(current_setting('test.actor', true), '')::uuid $$;
    create function is_trusted_firebase_user() returns boolean language sql stable as
      $$ select coalesce(current_setting('test.trusted', true), 'true') = 'true' $$;
    create function account_subscription_access_allowed(uuid) returns boolean language sql stable as
      $$ select coalesce(current_setting('test.access', true), 'true') = 'true' $$;
    create function group_subscription_history_start(uuid) returns timestamptz language sql stable as
      $$ select now() - interval '1 year' $$;
    create function assert_group_accepts_new_debt(uuid) returns uuid language plpgsql as $$
      begin
        if current_setting('test.frozen', true) = 'true' then raise exception 'New debts are frozen'; end if;
        return current_app_user_id();
      end;
    $$;
    create table test_capacity (used integer);
    insert into test_capacity values (0);
    create function claim_monthly_debt_capacity(uuid) returns void language plpgsql as $$
      begin
        update test_capacity set used = used + 1;
        if (select used from test_capacity) > coalesce(nullif(current_setting('test.limit', true), ''), '100')::integer
          then raise exception 'Monthly capacity exceeded'; end if;
      end;
    $$;
  `)
  const schema = await readFile(
    new URL('../schema.sql', import.meta.url),
    'utf8',
  )
  const start = schema.indexOf('create table if not exists public.debts (')
  await db.exec(schema.slice(start, schema.indexOf('\n);', start) + 3))
  await db.exec('alter table debts add column group_id uuid')
  for (const [filename, name] of [
    [
      '20261016120000_subscription_billing_and_group_control.sql',
      'assert_group_member',
    ],
    ['20261015110000_multitenant_security.sql', 'assert_debt_people_in_group'],
    ['20261015110000_multitenant_security.sql', 'record_audit_event'],
    [
      '20261016120000_subscription_billing_and_group_control.sql',
      'create_group_debt',
    ],
  ])
    await db.exec(await existingFunction(filename, name))

  // Existing expense already simplified/deleted: only its audit originals remain.
  await db.query(
    `insert into audit_events (group_id,event_type,metadata) values ($1,'debts.simplified',$2)`,
    [
      group,
      {
        originals: [
          {
            id: person(51),
            batch_id: person(50),
            group_id: group,
            debtor_id: person(2),
            creditor_id: person(1),
            debtor_name: 'Old debtor',
            creditor_name: 'Old payer',
            amount: 75,
            note: 'Older dinner',
            expense_date: '2026-12-01',
            created_at: new Date().toISOString(),
            created_by_name: 'Admin',
          },
        ],
      },
    ],
  )
  await db.exec(
    await readFile(
      new URL(
        '../migrations/20261207200000_expense_history.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
  backfill = (await db.query('select * from expense_history')).rows
  await db.exec(
    'revoke all on all tables in schema public from public, anon, authenticated',
  )
})

after(() => db.close())
beforeEach(async () => {
  await db.exec(`reset role; truncate expense_history, debts, audit_events, app_users, group_members;
    update test_capacity set used = 0;
    select set_config('test.actor', '${person(1)}', false);
    select set_config('test.trusted', 'true', false);
    select set_config('test.access', 'true', false);
    select set_config('test.frozen', 'false', false);
    select set_config('test.limit', '100', false);`)
  for (let n = 1; n <= 4; n++) {
    await db.query('insert into app_users values ($1,$2,$3)', [
      person(n),
      `Person ${n}`,
      `person${n}@example.com`,
    ])
    await db.query(
      `insert into group_members (group_id,user_id,role,status) values ($1,$2,$3,'active')`,
      [group, person(n), n === 1 ? 'admin' : 'member'],
    )
  }
})

const allocations = (paid = [300, 0, 0], shares = [100, 100, 100]) =>
  paid.map((amount, i) => ({
    personId: person(i + 1),
    paidAmount: amount,
    shareAmount: shares[i],
  }))
const create = async (
  participants = allocations(),
  total = 300,
  target = group,
  method = 'equal',
) =>
  (
    await db.query(
      'select create_group_expense($1,$2,current_date,$3,$4,$5) as ids',
      [
        target,
        'Dinner with friends',
        total,
        method,
        JSON.stringify(participants),
      ],
    )
  ).rows[0].ids
const history = async (page = 1, size = 20, search = '', target = group) =>
  (
    await db.query('select list_group_expense_history($1,$2,$3,$4) as result', [
      target,
      page,
      size,
      search,
    ])
  ).rows[0].result

test('backfills available historical transfers from cleanup audit without inventing a bill', () => {
  assert.equal(backfill.length, 1)
  assert.equal(backfill[0].source, 'legacy')
  assert.equal(backfill[0].total_amount, null)
  assert.deepEqual(backfill[0].participants, [])
  assert.equal(backfill[0].transfers[0].debtorName, 'Old debtor')
  assert.equal(backfill[0].transfers[0].amount, 75)
})

test('saves original total, payer, every share, creator, and real resulting debts', async () => {
  const ids = await create()
  const result = await history()
  const e = result.expenses[0]
  assert.equal(e.totalAmount, 300)
  assert.equal(e.splitMethod, 'equal')
  assert.equal(e.createdByName, 'Person 1')
  assert.equal(e.participants.length, 3)
  assert.equal(e.participants[0].paidAmount, 300)
  assert.equal(e.participants[0].shareAmount, 100)
  assert.equal(e.transfers.length, 2)
  assert.deepEqual(e.transfers.map((t) => t.id).sort(), ids.sort())
  assert.deepEqual(
    e.transfers.map((t) => t.amount),
    [100, 100],
  )
  assert.equal(
    (await db.query('select count(*)::int as n from debts')).rows[0].n,
    2,
  )
})

test('keeps participants with zero net and saves expenses that need no debts', async () => {
  assert.deepEqual(await create(allocations([100, 100, 100])), [])
  const e = (await history()).expenses[0]
  assert.equal(e.participants.length, 3)
  assert.equal(e.totalAmount, 300)
  assert.deepEqual(e.transfers, [])
})

test('handles multiple payers and fractional paise', async () => {
  await create(
    allocations([200.01, 99.99, 0], [100, 100, 100]),
    300,
    group,
    'amount',
  )
  assert.deepEqual(
    (await history()).expenses[0].transfers.map((t) => t.amount),
    [0.01, 100],
  )
})

test('history survives closing, editing, and deleting settlement debts', async () => {
  await create()
  const before = (await history()).expenses
  await db.exec(
    `update debts set status = 'closed', note = 'Changed'; delete from debts`,
  )
  assert.deepEqual((await history()).expenses, before)
})

test('rejects inconsistent totals, duplicate people, inactive and cross-group participants', async () => {
  await assert.rejects(create(allocations([250, 0, 0])), /add up/)
  await assert.rejects(
    create(allocations([300, 0, 0], [100, 100, 90])),
    /add up/,
  )
  const duplicate = allocations()
  duplicate[2].personId = person(2)
  await assert.rejects(create(duplicate), /add up/)
  await db.query(
    `update group_members set status = 'archived' where user_id = $1`,
    [person(3)],
  )
  await assert.rejects(create(), /Check the people/)
  const foreign = allocations()
  foreign[2].personId = person(99)
  await assert.rejects(create(foreign), /Check the people/)
  assert.equal((await history()).expenses.length, 0)
})

test('rejects negative, missing, and sub-paise allocations and invalid method', async () => {
  await assert.rejects(create(allocations([-1, 301, 0])), /Check/)
  await assert.rejects(create(allocations([299.999, 0.001, 0])), /Check/)
  const missing = allocations()
  delete missing[1].shareAmount
  await assert.rejects(create(missing), /Check/)
  await assert.rejects(
    create(allocations(), 300, group, 'made-up'),
    /valid expense/,
  )
})

test('rolls back history and every new debt when capacity is exhausted mid-save', async () => {
  await db.exec(`select set_config('test.limit','1',false)`)
  await assert.rejects(create(), /capacity/)
  assert.equal((await history()).expenses.length, 0)
  assert.equal(
    (await db.query('select count(*)::int as n from debts')).rows[0].n,
    0,
  )
  assert.equal(
    (await db.query('select used from test_capacity')).rows[0].used,
    0,
  )
})

test('enforces membership, admin creation, trusted identity, and subscription access via RPC', async () => {
  await create()
  await db.exec(
    `set role anon; select set_config('test.actor','${person(2)}',false)`,
  )
  assert.equal((await history()).expenses.length, 1, 'member can read')
  await assert.rejects(create(), /permission/)
  await assert.rejects(history(1, 20, '', otherGroup), /not a member/)
  await db.exec(`select set_config('test.trusted','false',false)`)
  await assert.rejects(history(), /Sign in/)
  await db.exec(
    `select set_config('test.trusted','true',false); select set_config('test.access','false',false)`,
  )
  await assert.rejects(history(), /expired/)
  await assert.rejects(
    db.query('select * from expense_history'),
    /permission denied/,
  )
})

test('frozen group cannot save expenses even when no debts are needed', async () => {
  await db.exec(`select set_config('test.frozen','true',false)`)
  await assert.rejects(create(allocations([100, 100, 100])), /frozen/)
})

test('paginates, searches descriptions and participants, and enforces history cutoff', async () => {
  for (let n = 0; n < 22; n++) await create()
  assert.equal((await history(1, 100)).expenses.length, 20)
  const second = await history(2)
  assert.equal(second.expenses.length, 2)
  assert.equal(second.pagination.total, 22)
  assert.equal((await history(1, 20, 'dinner')).pagination.total, 22)
  assert.equal((await history(1, 20, 'Person 2')).pagination.total, 22)
  assert.equal((await history(1, 20, 'absent')).pagination.total, 0)
  await db.exec(
    `update expense_history set created_at = now() - interval '2 years'`,
  )
  assert.equal((await history()).pagination.total, 0)
})

test('retains future legacy and imported batches before their debts are removed', async () => {
  const batch = person(70)
  for (const payer of [2, 3])
    await db.query(
      `select create_group_debt($1,$2,$3,25,'Imported meal',current_date,$4)`,
      [group, person(payer), person(1), batch],
    )
  const e = (await history()).expenses[0]
  assert.equal(e.source, 'legacy')
  assert.equal(e.totalAmount, null)
  assert.equal(e.transfers.length, 2)
  await db.exec('delete from debts')
  assert.deepEqual((await history()).expenses[0], e)
})
