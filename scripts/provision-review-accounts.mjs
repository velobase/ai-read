// Run from the Web container with node --input-type=module - <appleUserId> <googleUserId>.
// This only provisions account ownership and a non-commercial membership. No login codes.
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';

const ids = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
if (ids.length !== 2 || ids[0] === ids[1] || !ids.every((id) => id === '-' || uuid.test(id))) {
  throw new Error(
    'Expected two distinct lowercase UUIDv4 arguments, Apple first and Google second. Use - to skip one store.',
  );
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
const accounts = [
  { id: ids[0], email: 'apple-review@leafread.ai', name: 'Apple Review' },
  { id: ids[1], email: 'google-review@leafread.ai', name: 'Google Review' },
].filter((account) => account.id !== '-');
const ends = '2099-12-31T23:59:59.999Z';
const client = new Client({ connectionString: process.env.DATABASE_URL });

async function reviewPlan() {
  // Serialize with billing/admin.ts so both grants use the latest published action list.
  await client.query("SELECT pg_advisory_xact_lock(hashtext('bypage.billing.config'))");
  const {
    rows: [latest],
  } = await client.query(
    "SELECT version,config->'actions' AS actions FROM billing_config ORDER BY version DESC LIMIT 1",
  );
  if (!Array.isArray(latest?.actions) || !latest.actions.length)
    throw new Error('Missing billing actions. No memberships were granted.');
  const actions = latest.actions.map((item) => item?.id);
  if (
    actions.some((id) => typeof id !== 'string' || !id.trim()) ||
    new Set(actions).size !== actions.length
  )
    throw new Error('Invalid or duplicate billing actions.');
  const limit = { firstPurchase: false, times: 0, days: 0 };
  const plan = {
    sku: 'store-review',
    kind: 'subscription',
    name: { 'zh-CN': '审核会员', en: 'App Review Membership' },
    description: { 'zh-CN': '', en: '' },
    badge: { 'zh-CN': '', en: '' },
    enabled: false,
    credits: 0,
    period: 'year',
    rank: 1000,
    group: 'store-review',
    changeTo: [],
    benefits: actions.map((action) => ({
      action,
      access: 'unlimited',
      discountPercent: 0,
      quota: 0,
    })),
    limit,
    bonus: 0,
    bonusLimit: limit,
    mappings: [],
  };
  return { plan, version: latest.version };
}

async function provision({ id, email, name }, { plan, version }) {
  const key = 'admin:store-review:' + id;
  const actor = 'system:provision-review-accounts';
  const reason = name + ' access to all current member features, no credits or renewal';
  const grant = { op: 'grant', user: id, sku: plan.sku, credits: 0, ends, version };
  // Match email-identity.ts. Never promote, attach to or update a pre-existing identity.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['email:' + email]);
  const { rowCount } = await client.query(
    `SELECT id FROM "User" WHERE id=$1 OR lower(btrim(email))=$2
     UNION ALL SELECT "userId" FROM "Account" WHERE provider='email' AND lower(btrim("providerAccountId"))=$2`,
    [id, email],
  );
  if (rowCount)
    throw new Error('Email or user ID already in use for ' + name + '. Refusing to overwrite.');
  await client.query(
    `INSERT INTO "User" (id,name,email,"emailVerified","updatedAt","isAdmin")
     VALUES ($1,$2,$3,now(),now(),false)`,
    [id, name, email],
  );
  await client.query(
    `INSERT INTO "Account" (id,"userId",type,provider,"providerAccountId")
     VALUES ($1,$2,'store-review','email',$3)`,
    [randomUUID(), id, email],
  );
  // Match lockWallet() and skip the new-user credit grant for these isolated accounts.
  await client.query(
    'INSERT INTO billing_wallet (id,owner,invite,welcomed) VALUES ($1,$1,$2,true)',
    [id, randomBytes(10).toString('hex')],
  );
  await client.query(
    'INSERT INTO billing_identity (wallet,original,account_token) VALUES ($1,$1,$2)',
    [id, randomUUID()],
  );
  await client.query(
    `INSERT INTO billing_operation (wallet,key,operation,actor,reason,data)
     VALUES ($1,$2,'grant',$3,$4,$5::jsonb)`,
    [id, key, actor, reason, grant],
  );
  await client.query(
    `INSERT INTO billing_subscription (wallet,platform,source,sku,starts,ends,renewing,updated,plan)
     VALUES ($1,'admin',$2,$3,now(),$4,false,now(),$5::jsonb)`,
    [id, key, plan.sku, ends, plan],
  );
}

await client.connect();
try {
  await client.query('BEGIN');
  const snapshot = await reviewPlan();
  for (const account of accounts) await provision(account, snapshot);
  await client.query('COMMIT');
  console.log(
    JSON.stringify({
      accounts,
      version: snapshot.version,
      unlimitedActions: snapshot.plan.benefits.length,
      ends,
    }),
  );
} catch (error) {
  try {
    await client.query('ROLLBACK');
  } catch (rollbackError) {
    throw new AggregateError(
      [error, rollbackError],
      'Review account provisioning and rollback failed',
    );
  }
  throw error;
} finally {
  await client.end();
}
