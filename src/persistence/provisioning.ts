import type { Pool } from 'pg';
import { NovaError } from '../core/api.js';

interface ProvisioningRow {
  gateway_schema: boolean;
  app_user_schema: boolean;
  self_profile: boolean;
  self_contact: boolean;
  self_identity: boolean;
  record_identity: boolean;
  ensure_principal: boolean;
  principal_for_person: boolean;
}

/**
 * A fresh database can pass a connection ping while still missing the
 * bootstrap-owned roles and grants. Fail at startup with an actionable error
 * instead of letting the first login discover it as a generic permission
 * denied.
 *
 * The runtime connects as nova_gateway, which deliberately has no direct
 * SELECT on the self views; it can only read them after SET LOCAL ROLE to a
 * child role inherited from app_user. The view check therefore targets
 * app_user, while the function/schema checks target the actual gateway login.
 * Using current_user for everything would reject a correctly provisioned
 * deployment.
 */
export async function assertDatabaseProvisioned(pool: Pool): Promise<void> {
  const result = await pool.query<ProvisioningRow>(`
    select
      coalesce(
        has_schema_privilege(
          to_regrole('nova_gateway'),
          to_regnamespace('people'),
          'USAGE'
        ),
        false
      ) as gateway_schema,
      coalesce(
        has_schema_privilege(
          to_regrole('app_user'),
          to_regnamespace('people'),
          'USAGE'
        ),
        false
      ) as app_user_schema,
      coalesce(
        has_table_privilege(
          to_regrole('app_user'),
          to_regclass('people.v_self_profile'),
          'SELECT'
        ),
        false
      ) as self_profile,
      coalesce(
        has_table_privilege(
          to_regrole('app_user'),
          to_regclass('people.v_self_contact'),
          'SELECT'
        ),
        false
      ) as self_contact,
      coalesce(
        has_table_privilege(
          to_regrole('app_user'),
          to_regclass('people.v_self_identity'),
          'SELECT'
        ),
        false
      ) as self_identity,
      coalesce(
        has_function_privilege(
          to_regrole('nova_gateway'),
          to_regprocedure('people.record_identity(uuid,jsonb)'),
          'EXECUTE'
        ),
        false
      ) as record_identity,
      coalesce(
        has_function_privilege(
          to_regrole('nova_gateway'),
          to_regprocedure('people.ensure_principal(uuid)'),
          'EXECUTE'
        ),
        false
      ) as ensure_principal,
      coalesce(
        has_function_privilege(
          to_regrole('nova_gateway'),
          to_regprocedure('people.principal_for_person(uuid)'),
          'EXECUTE'
        ),
        false
      ) as principal_for_person
  `);

  const row = result.rows[0];
  const missing = row
    ? (
        [
          ['people schema USAGE for nova_gateway', row.gateway_schema],
          ['people schema USAGE for app_user', row.app_user_schema],
          ['people.v_self_profile SELECT for app_user', row.self_profile],
          ['people.v_self_contact SELECT for app_user', row.self_contact],
          ['people.v_self_identity SELECT for app_user', row.self_identity],
          ['people.record_identity EXECUTE for nova_gateway', row.record_identity],
          ['people.ensure_principal EXECUTE for nova_gateway', row.ensure_principal],
          ['people.principal_for_person EXECUTE for nova_gateway', row.principal_for_person],
        ] as const
      )
        .filter(([, ok]) => !ok)
        .map(([name]) => name)
    : ['provisioning query returned no row'];

  if (missing.length > 0) {
    throw new NovaError(
      'DB_NOT_PROVISIONED',
      'Database roles or grants are missing. Apply the database baseline (db/migrations/001_init.sql), run db/grants.sql as the bootstrap superuser, then restart nova-mcp.',
      { details: { missing } },
    );
  }
}
