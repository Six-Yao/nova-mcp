import type { QueryBuilder } from '../query.js';
import type {
  SelfContactRecord,
  SelfIdentityRecord,
  SelfProfileRecord,
} from '../records.js';

const PERSON_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_NAME_PATTERN = /^u_[0-9a-f]{32}$/;

/**
 * Derive the opaque role from the canonical person UUID. Deriving it (rather
 * than trusting an arbitrary role from a lookup) is what makes the SET LOCAL
 * ROLE below safe: only one valid identifier can ever reach the SQL text.
 */
export function personRoleName(personId: string): string {
  if (!PERSON_ID_PATTERN.test(personId)) {
    throw new Error('Invalid person id');
  }
  return `u_${personId.replaceAll('-', '').toLowerCase()}`;
}

/**
 * People-domain statements. The application never selects from people base
 * tables: it only keeps the projection current and reads the self views after
 * selecting the person's opaque child role.
 */
export function peopleStatements(q: QueryBuilder) {
  return {
    recordPersonIdentity(personId: string, identity: Record<string, string | string[]>) {
      return q.raw('select people.record_identity($1, $2::jsonb)', [
        personId,
        JSON.stringify(identity),
      ]);
    },

    ensurePersonPrincipal(personId: string) {
      return q.raw<{ role_name: string | null }>(
        'select people.ensure_principal($1) as role_name',
        [personId],
      );
    },

    principalForPerson(personId: string) {
      return q.raw<{ role_name: string | null }>(
        'select people.principal_for_person($1) as role_name',
        [personId],
      );
    },

    /**
     * SET LOCAL ROLE is transaction-scoped. The validation is not cosmetic:
     * this statement is the one place where an identifier becomes SQL text,
     * so anything outside the generated opaque-role shape is rejected before
     * a statement is built.
     */
    setLocalRole(roleName: string) {
      if (!ROLE_NAME_PATTERN.test(roleName)) {
        throw new Error('Invalid people role name');
      }
      return q.raw(`set local role "${roleName}"`);
    },

    selfProfile() {
      return q.raw<SelfProfileRecord>(
        `select person_id, username, display_name, department, status, updated_at
         from people.v_self_profile`,
      );
    },

    selfContact() {
      return q.raw<SelfContactRecord>(
        `select person_id, email, phone, updated_at
         from people.v_self_contact`,
      );
    },

    selfIdentity() {
      return q.raw<SelfIdentityRecord>(
        `select person_id, kind, value, updated_at
         from people.v_self_identity
         order by kind`,
      );
    },
  };
}
