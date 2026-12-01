CREATE TABLE nova.oauth_client_labels (
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  client_id text NOT NULL REFERENCES nova.oauth_clients(client_id) ON DELETE CASCADE,
  device_label text NOT NULL
    CHECK (char_length(device_label) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, client_id)
);
