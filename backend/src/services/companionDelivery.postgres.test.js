import { beforeAll, afterAll, it, expect, vi, describe } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import webPush from 'web-push';
import { query } from './db.js';
import { androidMessageDetails, hashAndroidSession, sendAndroidTestPush } from './androidWebPush.js';

vi.mock('./db.js', () => ({ query: vi.fn() }));
vi.mock('./hostValidation.js', () => ({ resolveForConnection: async () => ({ lookup: vi.fn() }) }));
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));

// All tables are temporary and private to this connection. No network push is sent.
describe.skipIf(!process.env.MAILFLOW_TEST_DATABASE_URL)('Web Push delivery across web and Android sessions', () => {
  const uid = randomUUID(), account = randomUUID(), other = randomUUID();
  const live = 'https://push.example.invalid/app';
  const web = 'https://push.example.invalid/browser';
  let db, sendPushToUser;
  beforeAll(async () => {
    vi.stubEnv('VAPID_PUBLIC_KEY', 'test-public');
    vi.stubEnv('VAPID_PRIVATE_KEY', 'test-private');
    ({ sendPushToUser } = await import('./pushNotifications.js'));
    db = new pg.Client({ connectionString: process.env.MAILFLOW_TEST_DATABASE_URL });
    await db.connect();
    await db.query(`
      CREATE TEMP TABLE users(id uuid PRIMARY KEY, preferences jsonb DEFAULT '{}');
      CREATE TEMP TABLE sessions(sid text PRIMARY KEY, sess jsonb, user_id text, expires_at timestamptz);
      CREATE TEMP TABLE push_subscriptions(id serial PRIMARY KEY,user_id uuid,endpoint text,p256dh text NOT NULL DEFAULT 'fixture', auth text NOT NULL DEFAULT 'fixture', UNIQUE(user_id,endpoint));
      CREATE TEMP TABLE email_accounts(id uuid PRIMARY KEY, user_id uuid, enabled boolean DEFAULT true);
      CREATE TEMP TABLE messages(id uuid PRIMARY KEY, account_id uuid, folder text DEFAULT 'INBOX', category text DEFAULT 'primary',
        from_name text, from_email text, subject text, is_read boolean DEFAULT false, is_deleted boolean DEFAULT false);
    `);
    await db.query('INSERT INTO users(id) VALUES($1)', [uid]);
    await db.query('INSERT INTO push_subscriptions(user_id,endpoint) VALUES ($1,$2)', [uid, web]);
    const migration = readFileSync(new URL('../../migrations/0088_android_push_subscriptions.sql', import.meta.url), 'utf8');
    await db.query(migration);
    await db.query(migration);
    await db.query('INSERT INTO email_accounts(id,user_id) VALUES($1,$2),($3,$4)', [account, uid, other, randomUUID()]);
    for (const [sid, locked, duration] of [['app', false, '1 day'], ['lock', true, '1 day'], ['expired', false, '-1 day']]) {
      await db.query(`INSERT INTO sessions VALUES($1,jsonb_build_object('userId',$2::text,'locked',$3::boolean),$2,now()+$4::interval)`,
        [sid, uid, locked, duration]);
      await db.query('INSERT INTO push_subscriptions(user_id,endpoint,android_session_hash) VALUES ($1,$2,$3)',
        [uid, 'https://push.example.invalid/' + sid, hashAndroidSession(sid)]);
    }
    query.mockImplementation((sql, params) => db.query(sql, params));
    webPush.sendNotification.mockResolvedValue({});
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.end();
  });
  it('preserves browser delivery, skips locked sessions and prunes expired subscriptions', async () => {
    const id = randomUUID();
    await sendPushToUser(uid, { title: 'sender', body: 'subject', messageId: id, pushMessageIds: [id] });
    const sent = new Map(webPush.sendNotification.mock.calls.map(([target, payload]) => [target.endpoint, JSON.parse(payload)]));
    expect(sent.size).toBe(2);
    expect(sent.get(live)).toEqual({ type: 'mailflow_android', ids: [id] });
    expect(sent.get(web)).toMatchObject({ title: 'sender', body: 'subject' });
    const kept = (await db.query('SELECT endpoint FROM push_subscriptions ORDER BY endpoint')).rows.map(row => row.endpoint);
    expect(kept).toEqual([live, web, 'https://push.example.invalid/lock']);
  });
  it('looks up only the signed-in user’s unread and undeleted mail, in request order', async () => {
    const ids = Array.from({ length: 5 }, () => randomUUID());
    for (let i = 0; i < ids.length; i++) {
      await db.query('INSERT INTO messages(id,account_id,subject,is_read,is_deleted) VALUES($1,$2,$3,$4,$5)',
        [ids[i], i === 2 ? other : account, 'test', i === 1, i === 3]);
    }
    const rows = await androidMessageDetails(uid, ids.slice().reverse());
    expect(rows.map(row => row.id)).toEqual([ids[4], ids[0]]);
  });
  it('rejects a test addressed to another device or a locked session', async () => {
    const nonce = randomUUID();
    const send = (sid, endpoint) => sendAndroidTestPush({ userId: uid, sessionHash: hashAndroidSession(sid), endpoint, nonce });
    webPush.sendNotification.mockClear();
    expect((await send('lock', live)).sent).toBe(false);
    expect((await send('lock', 'https://push.example.invalid/lock')).sent).toBe(false);
    expect((await send('app', web)).sent).toBe(false);
    expect((await send('app', live)).sent).toBe(true);
    expect(webPush.sendNotification).toHaveBeenCalledTimes(1);
    expect(JSON.parse(webPush.sendNotification.mock.calls[0][1])).toEqual({ type: 'mailflow_test', nonce });
  });
});
