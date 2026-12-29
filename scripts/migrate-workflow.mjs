import { migrateDatabase } from '@workflow/world-postgres';
import { escapeIdentifier, Pool } from 'pg';

// Run in the migration job with the database owner. The web role cannot execute
// CREATE SCHEMA, which the SDK calls even on an already migrated database.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required to migrate Workflow storage.');
const pool = new Pool({ connectionString, max: 1 });

async function grantWorkerAccess(runtimeRole) {
  const role = escapeIdentifier(runtimeRole);
  // Graphile enables row-level security on these tables. Its worker checks
  // migrations on startup and uses the private tables under the caller's role.
  const tables = ['jobs', 'job_queues', 'tasks', 'known_crontabs'].map(
    (name) => 'graphile_worker._private_' + name,
  );
  await pool.query(`
    GRANT USAGE ON SCHEMA workflow, graphile_worker TO ${role};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA workflow TO ${role};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA workflow, graphile_worker TO ${role};
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA graphile_worker TO ${role};
    GRANT SELECT ON graphile_worker.migrations, graphile_worker.jobs TO ${role};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ${tables.join(', ')} TO ${role};
    ${tables
      .map(
        (table) => `
      DROP POLICY IF EXISTS bypage_worker ON ${table};
      CREATE POLICY bypage_worker ON ${table} TO ${role} USING (true) WITH CHECK (true);
    `,
      )
      .join('\n')}
  `);
}

try {
  const {
    rows: [db],
  } = await pool.query(`
    SELECT current_database() AS name, current_user AS migrator,
           to_regnamespace('pgboss') IS NOT NULL AS legacy_queue
  `);
  // The SDK's 0008 upgrade assumes it owns pg-boss and would drop its schema.
  if (db.legacy_queue) {
    throw new Error(
      'Existing pgboss schema detected. Isolate the Workflow database before migration.',
    );
  }
  const { applied } = await migrateDatabase(pool);
  const runtimeRole =
    process.env.BYPAGE_WORKFLOW_RUNTIME_ROLE ||
    (db.name === 'leafread' ? 'leafread_app' : db.migrator);
  if (runtimeRole !== db.migrator) await grantWorkerAccess(runtimeRole);
  console.info('Workflow storage ready', { applied, runtimeRole });
} finally {
  await pool.end();
}
