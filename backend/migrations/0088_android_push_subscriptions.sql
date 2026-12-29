-- Android companion Web Push subscriptions belong to one app session. Bind an Android
-- subscription to that session with a SHA-256 hash of its id, never the raw session id.
-- Browser subscriptions leave this NULL and keep their existing user-wide behavior.
ALTER TABLE push_subscriptions
  ADD COLUMN IF NOT EXISTS android_session_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_android_session_hash
  ON push_subscriptions(android_session_hash)
  WHERE android_session_hash IS NOT NULL;
