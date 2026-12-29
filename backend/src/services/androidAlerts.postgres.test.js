import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import WebSocket from 'ws';
import sharp from 'sharp';
vi.mock('./db.js', () => ({ query: vi.fn() }));
import { query } from './db.js';
import { rememberAndroidAlerts, resumeAndroidAlerts, forgetAndroidAlerts } from './androidAlerts.js';
import { createWebSocketServer, setupWebSocket } from './websocket.js';
import { createNotificationAvatarHandler } from '../routes/notificationAvatar.js';

describe.skipIf(!process.env.MAILFLOW_TEST_DATABASE_URL)('Android notification lease on PostgreSQL', () => {
  let db;
  const owner = randomUUID(), other = randomUUID(), account = randomUUID(), theirs = randomUUID();
  const optIn = randomUUID(), session = 'one';
  const resume = (id = session, opt = optIn) => resumeAndroidAlerts(owner, id, opt);
  async function arrive(folder = 'INBOX', accountId = account) {
    const id = randomUUID();
    await db.query("INSERT INTO messages(id,account_id,folder,subject) VALUES($1,$2,$3,'private subject')", [id, accountId, folder]);
    return { id, folder, subject: 'private subject', fromEmail: 'tester@demo.invalid' };
  }
  beforeAll(async () => {
    db = new pg.Client({ connectionString: process.env.MAILFLOW_TEST_DATABASE_URL });
    await db.connect();
    await db.query(`
      CREATE TEMP TABLE sessions(sid text PRIMARY KEY, user_id text, sess jsonb, expires_at timestamptz);
      CREATE TEMP TABLE kv_store(key text PRIMARY KEY, value text, expires_at timestamptz);
      CREATE TEMP TABLE users(id uuid PRIMARY KEY, preferences jsonb DEFAULT '{}');
      CREATE TEMP TABLE contacts(user_id uuid, primary_email text, photo_data text);
      CREATE TEMP TABLE email_accounts(id uuid PRIMARY KEY, user_id uuid, enabled boolean DEFAULT true,
        notifications_enabled boolean DEFAULT true);
      CREATE TEMP TABLE messages(id uuid PRIMARY KEY, account_id uuid, folder text, is_read boolean DEFAULT false,
        is_deleted boolean DEFAULT false, category text DEFAULT 'primary', from_name text, from_email text, subject text)`);
    query.mockImplementation((sql, params) => db.query(sql, params));
  });
  afterAll(async () => { await db?.end(); });
  beforeEach(async () => {
    await db.query('TRUNCATE sessions, kv_store, email_accounts, messages, users, contacts');
    await db.query(`INSERT INTO sessions(sid,user_id,sess,expires_at)
      SELECT sid, uid, jsonb_build_object('userId', uid), now() + interval '2 days' FROM
        (VALUES('one',$1::text),('two',$1::text),('other',$2::text)) AS t(sid,uid)`, [owner, other]);
    await db.query('INSERT INTO email_accounts(id,user_id) VALUES($1,$2),($3,$4)', [account, owner, theirs, other]);
  });

  it('starts empty per device and stores only short-lived alert references', async () => {
    const before = await arrive();
    await rememberAndroidAlerts(owner, [before]);
    expect((await db.query('SELECT * FROM kv_store')).rows).toEqual([]);
    expect((await resume()).messages).toEqual([]);
    const mail = await arrive();
    await rememberAndroidAlerts(owner, [mail]);
    const { rows } = await db.query('SELECT key, value FROM kv_store');
    expect(rows).toHaveLength(1);
    expect(rows[0].value).not.toMatch(/private subject|tester@/);
    expect((await resume()).messages).toMatchObject([{ id: mail.id, subject: 'private subject', category: 'primary' }]);
    expect((await resume('two')).messages).toEqual([]);
    expect((await resume('one', randomUUID())).messages).toEqual([]);
  });

  it('omits read, deleted, moved, disabled, foreign and muted arrivals, preserving explicit notify rules', async () => {
    await resume();
    const [read, moved, deleted, muted] = [await arrive(), await arrive(), await arrive(), await arrive()];
    const filed = await arrive('Project'), foreign = await arrive('INBOX', theirs);
    await rememberAndroidAlerts(owner, [read, moved, deleted, muted, filed, foreign], new Set([filed.id]));
    await db.query('UPDATE messages SET is_read = true WHERE id=$1', [read.id]);
    await db.query("UPDATE messages SET folder='Archive' WHERE id=$1", [moved.id]);
    await db.query('UPDATE messages SET is_deleted=true WHERE id=$1', [deleted.id]);
    await db.query('UPDATE email_accounts SET notifications_enabled=false WHERE id=$1', [account]);
    const snapshot = await resume();
    expect(snapshot.messages).toMatchObject([{ id: filed.id, folder: 'Project' }]);
    expect(snapshot.tracked).toContain(read.id);
    expect(snapshot.tracked).not.toContain(foreign.id);
    await db.query('UPDATE email_accounts SET enabled=false WHERE id=$1', [account]);
    expect((await resume()).messages).toEqual([]);
  });

  it('blocks mismatched, locked, expired and revoked sessions even on an open socket', async () => {
    expect(await resume('other')).toBeNull();
    await resume();
    await db.query(`UPDATE sessions SET sess=sess || '{"locked":true}'::jsonb WHERE sid='one'`);
    await rememberAndroidAlerts(owner, [await arrive()]);
    expect(await resume()).toBeNull();
    await db.query(`UPDATE sessions SET sess=sess-'locked' WHERE sid='one'`);
    expect((await resume()).messages).toEqual([]);
    await rememberAndroidAlerts(owner, [await arrive()]);
    await db.query(`UPDATE sessions SET expires_at=now() WHERE sid='one'`);
    expect(await resume()).toBeNull();
    await db.query("DELETE FROM sessions WHERE sid='one'");
    expect(await resume()).toBeNull();
  });

  it('does not let an old opt-out erase a newer opt-in and expires the lease', async () => {
    const newer = randomUUID();
    await resume();
    await resume('one', newer);
    await rememberAndroidAlerts(owner, [await arrive()]);
    await forgetAndroidAlerts('one', optIn);
    expect((await resume('one', newer)).messages).toHaveLength(1);
    await forgetAndroidAlerts('one', newer);
    expect((await resume('one', newer)).messages).toHaveLength(0);
    await rememberAndroidAlerts(owner, [await arrive()]);
    await db.query("UPDATE kv_store SET expires_at=now() - interval '1 second'");
    expect((await resume('one', newer)).messages).toHaveLength(0);
  });

  it('retains at most the latest 100 records and drops old arrivals on active leases', async () => {
    await resume();
    const batch = Array.from({ length: 110 }, () => ({ id: randomUUID(), folder: 'INBOX' }));
    await db.query("INSERT INTO messages(id, account_id, folder) SELECT unnest($1::uuid[]), $2, 'INBOX'",
      [batch.map(row => row.id), account]);
    await rememberAndroidAlerts(owner, batch.slice(0, 50));
    await rememberAndroidAlerts(owner, batch.slice(50));
    expect((await resume()).tracked).toEqual(batch.slice(-100).map(row => row.id));
    expect((await resume()).tracked).not.toContain(batch[0].id);
    await db.query(`UPDATE kv_store SET value=jsonb_set(value::jsonb,'{items,0,at}','0')::text`);
    expect((await resume()).tracked).toHaveLength(99);
  });

  it('recovers offline arrivals through a reconnected authenticated WebSocket without extending the session', async () => {
    const server = createServer();
    const wss = createWebSocketServer(server);
    setupWebSocket(wss, (req, _res, next) => {
      req.session = { userId: owner };
      req.sessionID = session;
      next();
    }, { connectAllForUser: async () => {} });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const expiry = async () => (await db.query('SELECT expires_at FROM sessions WHERE sid=$1', [session])).rows[0].expires_at;
    async function connect() {
      const client = new WebSocket('ws://127.0.0.1:' + server.address().port);
      try {
        const next = async () => JSON.parse((await once(client, 'message'))[0]);
        expect(await next()).toEqual({ type: 'connected' });
        client.send(JSON.stringify({ type: 'android_alerts', optIn }));
        return await next();
      } finally {
        client.terminate();
      }
    }
    try {
      const before = await expiry();
      expect((await connect()).messages).toEqual([]);
      const first = await arrive(), second = await arrive();
      await rememberAndroidAlerts(owner, [first, second]);
      await db.query('UPDATE messages SET is_read=true WHERE id=$1', [second.id]);
      expect((await connect()).messages).toMatchObject([{ id: first.id }]);
      expect(await expiry()).toEqual(before);
    } finally {
      await new Promise(resolve => wss.close(resolve));
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('returns a cached native contact avatar only for an owned message with an active session', async () => {
    const image = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#6750a4' } }).png().toBuffer();
    await db.query('INSERT INTO users(id) VALUES($1),($2)', [owner, other]);
    await db.query("INSERT INTO contacts VALUES($1, 'tester@example.invalid', $2)", [owner, image.toString('base64')]);
    const ownMail = await arrive(), foreign = await arrive('INBOX', theirs);
    await db.query("UPDATE messages SET from_email='tester@example.invalid'");
    const handler = createNotificationAvatarHandler({ native: true });
    async function avatar(id) {
      let result = null;
      const res = { set: () => {}, type() { return this; }, status() { return this; },
        send: data => { result = data; }, end: () => {} };
      await handler({ params: { id }, session: { userId: owner }, sessionID: session }, res);
      return result;
    }
    expect((await sharp(await avatar(ownMail.id)).metadata()).format).toBe('png');
    expect(await avatar(foreign.id)).toBeNull();
    await db.query('DELETE FROM sessions WHERE sid=$1', [session]);
    expect(await avatar(ownMail.id)).toBeNull();
  });
});
