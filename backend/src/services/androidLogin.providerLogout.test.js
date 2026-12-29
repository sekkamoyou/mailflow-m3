import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';

vi.mock('./db.js', () => ({ query: vi.fn() }));
vi.mock('./kvStore.js', () => ({ kv: { set: vi.fn() } }));
import { query } from './db.js';
import { redeemAndroidGrant } from './androidLogin.js';

const digest = s => createHash('sha256').update(s).digest('base64url');
const verifier = randomBytes(32).toString('base64url');
beforeEach(() => vi.clearAllMocks());

describe('Android exchange source session provider link', () => {
  it('reads the OIDC provider and id token from the same validated browser session', async () => {
    const row = {
      id: '7', username: 'maria', is_admin: false,
      oidc_provider_id: 'provider-1', oidc_id_token: 'id-token-1',
    };
    query.mockResolvedValueOnce({ rows: [row] });

    const result = await redeemAndroidGrant(verifier, verifier);

    expect(result).toEqual(row);
    const [sql, params] = query.mock.calls[0];
    expect(params).toEqual([
      'android_grant:' + digest(verifier),
      digest(verifier),
    ]);
    expect(sql).toContain("s.sess->>'oidcProviderId' AS oidc_provider_id");
    expect(sql).toContain("s.sess->>'oidcIdToken' AS oidc_id_token");
    // The source session must still belong to the same, unlocked, unexpired owner.
    expect(sql).toContain("s.sid = c.grant_data->>'sid' AND s.user_id = c.grant_data->>'ownerId'");
    expect(sql).toContain("s.expires_at > now() AND s.sess->>'userId' = s.user_id");
    expect(sql).toContain("COALESCE(s.sess->>'locked','false') = 'false'");
    expect(sql).not.toMatch(/oidcPending|reauth|linkConfirmation/);
  });

  it('returns null for a malformed grant before reading the database', async () => {
    expect(await redeemAndroidGrant('bad', verifier)).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});
