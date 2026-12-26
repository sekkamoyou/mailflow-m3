import { expect, it, vi } from 'vitest';
import pg from 'pg';
import { query } from './db.js';
import { messageMetadata } from './messageMetadata.js';

vi.mock('./db.js', () => ({ query: vi.fn() }));

it.skipIf(!process.env.MAILFLOW_TEST_DATABASE_URL)('metadata matches live copies only within their account and never groups missing Message-IDs', async () => {
  const db = new pg.Client({ connectionString: process.env.MAILFLOW_TEST_DATABASE_URL });
  await db.connect();
  try {
    query.mockImplementation((sql, values) => db.query(sql, values));
    await db.query(`
      CREATE TEMP TABLE email_accounts (id text, user_id text);
      CREATE TEMP TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id text, folder text, message_id text, is_deleted boolean, snippet text DEFAULT 'Preview',
        body_text text, body_html text);
      INSERT INTO email_accounts VALUES ('work','owner'), ('home','owner'), ('other','someone');
      INSERT INTO messages (account_id, folder, message_id, is_deleted) VALUES
        ('work','INBOX','<id>',false), ('work','Label','<id>',false), ('work','Label','<id>',false),
        ('work','Trash','<id>',true), ('home','Personal','<id>',false), ('other','Private','<id>',false),
        ('work','Missing',NULL,false), ('work','Another',NULL,false),
        ('work','Empty','',false), ('work','Other','',false)
    `);
    const { rows } = await db.query("SELECT id, folder FROM messages WHERE folder IN ('INBOX','Missing','Empty','Private','Trash')");
    const ids = Object.fromEntries(rows.map(row => [row.folder, row.id]));
    const result = await messageMetadata('owner', Object.values(ids));
    expect(Object.fromEntries(result.map(m => [m.id, m.folder_paths]))).toEqual({
      [ids.INBOX]: ['INBOX', 'Label'], [ids.Missing]: ['Missing'], [ids.Empty]: ['Empty'],
    });
  } finally {
    await db.end();
  }
});
