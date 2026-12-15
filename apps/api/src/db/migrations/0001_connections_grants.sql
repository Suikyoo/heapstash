CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  host text NOT NULL,
  port integer NOT NULL DEFAULT 22 CHECK (port BETWEEN 1 AND 65535),
  username text NOT NULL,
  root_path text NOT NULL DEFAULT '/',
  credential_ciphertext text NOT NULL,
  credential_nonce text NOT NULL,
  credential_tag text NOT NULL,
  host_key_fingerprint text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE grants (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('none', 'read-only', 'read-write')),
  PRIMARY KEY (user_id, connection_id)
);
