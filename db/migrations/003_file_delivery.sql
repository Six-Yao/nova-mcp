CREATE TABLE nova.box_connections (
  user_id uuid PRIMARY KEY REFERENCES nova.users(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('connected', 'failed')),
  repo_id text,
  token_envelope text,
  connected_at timestamptz,
  last_attempt_at timestamptz NOT NULL,
  last_error_code text,
  updated_at timestamptz NOT NULL,
  CHECK (
    (
      status = 'connected'
      AND repo_id IS NOT NULL
      AND token_envelope IS NOT NULL
      AND connected_at IS NOT NULL
      AND last_error_code IS NULL
    )
    OR (
      status = 'failed'
      AND repo_id IS NULL
      AND token_envelope IS NULL
      AND connected_at IS NULL
      AND last_error_code IS NOT NULL
    )
  )
);

CREATE TABLE nova.file_deliveries (
  id text PRIMARY KEY
    CHECK (id ~ '^fd_[A-Za-z0-9_-]{16,64}$'),
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  principal_kind text NOT NULL
    CHECK (principal_kind IN ('agent', 'oauth_client')),
  principal_id text NOT NULL,
  managed_mcp_id uuid NOT NULL REFERENCES nova.managed_mcps(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL
    REFERENCES nova.managed_mcp_installations(id) ON DELETE CASCADE,
  filename text NOT NULL CHECK (octet_length(filename) BETWEEN 1 AND 255),
  box_path text NOT NULL
    CHECK (box_path = '/nova-deliveries/' || id || '/'),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  cleanup_status text NOT NULL DEFAULT 'active'
    CHECK (cleanup_status IN ('active', 'pending', 'done')),
  cleanup_attempts integer NOT NULL DEFAULT 0
    CHECK (cleanup_attempts >= 0),
  cleanup_error_code text,
  cleanup_lease_owner text,
  cleanup_lease_until timestamptz,
  deleted_at timestamptz,
  updated_at timestamptz NOT NULL,
  CHECK (expires_at > created_at),
  CHECK (
    (
      cleanup_status = 'active'
      AND deleted_at IS NULL
      AND cleanup_error_code IS NULL
    )
    OR (
      cleanup_status = 'pending'
      AND deleted_at IS NULL
    )
    OR (
      cleanup_status = 'done'
      AND deleted_at IS NOT NULL
      AND cleanup_error_code IS NULL
      AND cleanup_lease_owner IS NULL
      AND cleanup_lease_until IS NULL
    )
  )
);

CREATE INDEX file_deliveries_user_created
  ON nova.file_deliveries (user_id, created_at DESC);

CREATE INDEX file_deliveries_cleanup
  ON nova.file_deliveries (cleanup_status, expires_at)
  WHERE cleanup_status <> 'done';
