/** Used by the periodic cleanup queries; `$1` is the grace period in seconds. */
export const EXPIRED_PREDICATE = `expires_at < now() - ($1::int * interval '1 second')`;

/** The auth user projection shared by agent sessions and OAuth tokens. */
export function authUserProjection(alias: string): string[] {
  return [
    `${alias}.id as auth_user_id`,
    `${alias}.username as auth_username`,
    `${alias}.display_name as auth_display_name`,
  ];
}
