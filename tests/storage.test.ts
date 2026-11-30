import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalDatabase, FileBucket } from "../lib/local-storage.ts";
import { DEFAULT_ROUTING } from "../lib/domain.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const NOW = "2026-11-30T10:00:00.000Z";
function temporaryDirectory(t: { after: (fn: () => void) => void }) {
  const root = resolve(tmpdir());
  const directory = mkdtempSync(join(root, "supportdesk-storage-"));
  t.after(() => {
    const target = resolve(directory);
    assert.equal(dirname(target), root);
    assert.ok(basename(target).startsWith("supportdesk-storage-"));
    rmSync(target, { recursive: true, force: true });
  });
  return directory;
}
function legacyDatabase(directory: string) {
  const db = new DatabaseSync(join(directory, "supportdesk.sqlite"));
  db.exec(readFileSync(join(MIGRATIONS, "0000_curious_clint_barton.sql"), "utf8"));
  db.exec("PRAGMA user_version=1; PRAGMA foreign_keys=ON;");
  db.prepare("INSERT INTO workspaces(id,routing_json,next_ref,created_at) VALUES(?,?,?,?)").run("legacy-workspace", JSON.stringify(DEFAULT_ROUTING), 1055, NOW);
  db.prepare("INSERT INTO tickets(id,workspace_id,reference,title,description,category,department,subject,priority,status,assigned_team,assignee_id,created_by_id,created_at,updated_at,due_at,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run("legacy-ticket", "legacy-workspace", "SD-1055", "Preserve this fee request", "Legacy information must survive the version upgrade.", "fees", "CSE", "", "normal", "in_progress", "Accounts", "staff-accounts", "student-maya", NOW, NOW, NOW, 4);
  db.prepare("INSERT INTO messages(id,ticket_id,author_id,author_name,author_role,body,created_at) VALUES(?,?,?,?,?,?,?)").run("legacy-message", "legacy-ticket", "staff-accounts", "Accounts Officer", "staff", "The original recorded response", NOW);
  db.prepare("INSERT INTO events(id,ticket_id,label,actor_name,created_at) VALUES(?,?,?,?,?)").run("legacy-event", "legacy-ticket", "Original timeline entry", "Maya Iyer", NOW);
  db.close();
}

test("version 1 upgrades to version 3 without losing legacy records and produces a readable backup", t => {
  const directory = temporaryDirectory(t);
  legacyDatabase(directory);
  const upgraded = new LocalDatabase(directory, MIGRATIONS);
  try {
    assert.equal(upgraded.sqlite.prepare("PRAGMA user_version").get()!.user_version, 3);
    const ticket = upgraded.sqlite.prepare("SELECT * FROM tickets WHERE id='legacy-ticket'").get()!;
    assert.equal(ticket.title, "Preserve this fee request");
    assert.equal(ticket.revision, 4);
    assert.equal(ticket.escalated, 0);
    assert.equal(upgraded.sqlite.prepare("SELECT body FROM messages").get()!.body, "The original recorded response");
    assert.equal(upgraded.sqlite.prepare("SELECT label FROM events").get()!.label, "Original timeline entry");
    assert.equal(upgraded.sqlite.prepare("SELECT COUNT(*) AS count FROM auth_users").get()!.count, 0);
    assert.equal(upgraded.sqlite.prepare("SELECT COUNT(*) AS count FROM internal_notes").get()!.count, 0);
    assert.deepEqual(upgraded.sqlite.prepare("PRAGMA foreign_key_check").all(), []);
    const backups = readdirSync(join(directory, "migration-backups")).filter(name => name.endsWith(".sqlite"));
    assert.equal(backups.length, 1);
    const backup = new DatabaseSync(join(directory, "migration-backups", backups[0]), { readOnly: true });
    try {
      assert.equal(backup.prepare("PRAGMA user_version").get()!.user_version, 1);
      assert.equal(backup.prepare("SELECT title FROM tickets WHERE id='legacy-ticket'").get()!.title, ticket.title);
      assert.equal(backup.prepare("SELECT name FROM sqlite_master WHERE name='auth_users'").get(), undefined);
    } finally { backup.close(); }
  } finally { upgraded.sqlite.close(); }
  const reopened = new LocalDatabase(directory, MIGRATIONS);
  try {
    assert.equal(reopened.sqlite.prepare("PRAGMA user_version").get()!.user_version, 3);
    // Reading a WAL-mode backup can create SQLite's -wal/-shm sidecars.
    assert.equal(readdirSync(join(directory, "migration-backups")).filter(name => name.endsWith(".sqlite")).length, 1);
    assert.equal(reopened.sqlite.prepare("SELECT COUNT(*) AS count FROM tickets").get()!.count, 1);
  } finally { reopened.sqlite.close(); }
});

test("a failed migration rolls back its statements and leaves the old database and backup usable", t => {
  const directory = temporaryDirectory(t);
  legacyDatabase(directory);
  const migrations = join(directory, "broken-migrations");
  mkdirSync(migrations);
  writeFileSync(join(migrations, "0000_core.sql"), readFileSync(join(MIGRATIONS, "0000_curious_clint_barton.sql")));
  writeFileSync(join(migrations, "0001_broken.sql"), "CREATE TABLE transient_change(id TEXT); INSERT INTO table_that_does_not_exist VALUES('fail');");
  assert.throws(() => new LocalDatabase(directory, migrations), /no such table/);
  const db = new DatabaseSync(join(directory, "supportdesk.sqlite"));
  try {
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 1);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='transient_change'").get(), undefined);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM tickets").get()!.count, 1);
    assert.equal(readdirSync(join(directory, "migration-backups")).length, 1);
  } finally { db.close(); }
});

test("database batch failures roll back earlier writes and future-version databases are rejected safely", async t => {
  const directory = temporaryDirectory(t);
  const db = new LocalDatabase(directory, MIGRATIONS);
  try {
    await assert.rejects(db.batch([
      db.prepare("INSERT INTO workspaces(id,routing_json,next_ref,created_at) VALUES(?,?,?,?)").bind("rollback-me", JSON.stringify(DEFAULT_ROUTING), 1000, NOW),
      db.prepare("INSERT INTO events(id,ticket_id,label,actor_name,created_at) VALUES(?,?,?,?,?)").bind("invalid-event", "missing-ticket", "Must fail", "Test", NOW),
    ]), /FOREIGN KEY/);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS count FROM workspaces").get()!.count, 0);
    db.sqlite.exec("PRAGMA user_version=99");
  } finally { db.sqlite.close(); }
  assert.throws(() => new LocalDatabase(directory, MIGRATIONS), /newer SupportDesk release/);
  const unchanged = new DatabaseSync(join(directory, "supportdesk.sqlite"));
  try { assert.equal(unchanged.prepare("PRAGMA user_version").get()!.user_version, 99); }
  finally { unchanged.close(); }
});

test("file storage hashes object keys, persists content, and never silently overwrites an object", async t => {
  const directory = temporaryDirectory(t);
  const uploads = join(directory, "uploads");
  const bucket = new FileBucket(uploads);
  const key = "../../outside/sensitive/receipt.pdf";
  const bytes = new Uint8Array([37, 80, 68, 70, 45, 49]);
  await bucket.put(key, bytes);
  assert.equal(dirname(bucket.filePath(key)), uploads);
  assert.match(basename(bucket.filePath(key)), /^[a-f0-9]{64}$/);
  await assert.rejects(bucket.put(key, new Uint8Array([0])), /EEXIST/);
  const reopened = new FileBucket(uploads);
  assert.deepEqual((await reopened.get(key))!.body, bytes);
  assert.equal(await reopened.get("not-present"), null);
  await reopened.delete(key);
  await reopened.delete(key);
  assert.equal(await reopened.get(key), null);
  assert.deepEqual(readdirSync(uploads), []);
});
