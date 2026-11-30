import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHandler } from "../lib/server-core.ts";
import { DEFAULT_ROUTING } from "../lib/domain.ts";

// This adapter executes the handler's real SQL with foreign keys and atomic batches.
// It replaces the Cloudflare binding only; no application behaviour is mocked.
class Statement {
  db: SQLiteD1;
  sql: string;
  values: Array<string | number | null> = [];
  constructor(db: SQLiteD1, sql: string) { this.db = db; this.sql = sql; }
  bind(...values: Array<string | number | null>) { const next = new Statement(this.db, this.sql); next.values = values; return next; }
  async first<T>() { return (this.db.sqlite.prepare(this.sql).get(...this.values) ?? null) as T | null; }
  async all<T>() { return { results: this.db.sqlite.prepare(this.sql).all(...this.values) as T[], success: true }; }
  execute() {
    const result = this.db.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
  async run() { return this.execute(); }
}

class SQLiteD1 {
  sqlite = new DatabaseSync(":memory:");
  beforeBatch: ((statements: Statement[]) => Promise<void>) | null = null;
  constructor() {
    this.sqlite.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, routing_json TEXT NOT NULL, next_ref INTEGER NOT NULL DEFAULT 1050, created_at TEXT NOT NULL);
      CREATE TABLE tickets (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), reference TEXT NOT NULL,
        title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, department TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL, status TEXT NOT NULL, assigned_team TEXT NOT NULL,
        assignee_id TEXT, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        due_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, last_operation TEXT NOT NULL DEFAULT 'seed'
      );
      CREATE TABLE messages (id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), author_id TEXT NOT NULL, author_name TEXT NOT NULL, author_role TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE events (id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), label TEXT NOT NULL, actor_name TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE attachments (id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), name TEXT NOT NULL, size INTEGER NOT NULL, type TEXT NOT NULL, object_key TEXT NOT NULL, created_at TEXT NOT NULL);
    `);
  }
  prepare(sql: string) { return new Statement(this, sql); }
  async batch(statements: Statement[]) {
    if (this.beforeBatch) await this.beforeBatch(statements);
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map(statement => statement.execute());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) { this.sqlite.exec("ROLLBACK"); throw error; }
  }
}

class MemoryBucket {
  objects = new Map<string, Uint8Array>();
  async put(key: string, value: Uint8Array) { this.objects.set(key, new Uint8Array(value)); return {}; }
  async get(key: string) { const body = this.objects.get(key); return body ? { body } : null; }
  async delete(key: string) { this.objects.delete(key); }
}

type CallOptions = { actor?: string; user?: string | null; method?: string; body?: unknown; origin?: string };
function setup() {
  const db = new SQLiteD1();
  const bucket = new MemoryBucket();
  const handlers = new Map<string | null, ReturnType<typeof createHandler>>();
  async function api(path: string, options: CallOptions = {}) {
    const user = options.user === undefined ? "workspace-alice" : options.user;
    if (!handlers.has(user)) handlers.set(user, createHandler({
      env: { DB: db as unknown as D1Database, BUCKET: bucket as unknown as R2Bucket },
      getChatGPTUser: async () => user ? { userId: user, displayName: user } : null,
    }));
    const headers = new Headers({ cookie: `sd-persona=${options.actor ?? "student-maya"}` });
    if (options.origin) headers.set("origin", options.origin);
    let body: BodyInit | undefined;
    if (options.body instanceof FormData) body = options.body;
    else if (options.body !== undefined) { body = JSON.stringify(options.body); headers.set("content-type", "application/json"); }
    return handlers.get(user)!(new Request(`https://supportdesk.test/api/${path}`, { method: options.method ?? (body ? "POST" : "GET"), headers, body }));
  }
  async function create(category = "fees") {
    const result = await api("tickets", { body: { title: "Please review my payment status", description: "This is a fictional test request for a payment that has not appeared in the portal.", category, department: "CSE", priority: "normal", subject: "" } });
    assert.equal(result.status, 201, await result.clone().text());
    return (await result.json()).ticket;
  }
  return { db, bucket, api, create, close: () => db.sqlite.close() };
}

test("authentication is required before any workspace is created", async () => {
  const h = setup();
  try {
    const response = await h.api("workspace", { user: null });
    assert.equal(response.status, 401);
    assert.equal(h.db.sqlite.prepare("SELECT count(*) AS count FROM workspaces").get()!.count, 0);
  } finally { h.close(); }
});

test("student requests are routed and client-supplied ownership/status are ignored", async () => {
  const h = setup();
  try {
    const response = await h.api("tickets", { body: { title: "Fee status still pending", description: "The sample transaction was completed but the fee record still shows pending.", category: "fees", department: "CSE", priority: "urgent", status: "resolved", createdById: "student-arjun", assignedTeam: "HOD" } });
    assert.equal(response.status, 201);
    const { ticket } = await response.json();
    assert.equal(ticket.createdById, "student-maya");
    assert.equal(ticket.assignedTeam, "Accounts");
    assert.equal(ticket.assigneeId, "staff-accounts");
    assert.equal(ticket.status, "open");
    assert.match(ticket.reference, /^SD-\d+$/);
    const detail = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(detail.events.length, 1);
    assert.equal(detail.messages.length, 0);
  } finally { h.close(); }
});

test("students cannot draft, resolve, change staff status or configure routing", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    for (const body of [{ action: "draft" }, { action: "status", revision: 0, status: "resolved" }, { action: "reply", revision: 0, body: "I declare this resolved.", status: "resolved" }, { action: "claim", revision: 0 }]) {
      assert.equal((await h.api(`tickets/${ticket.id}`, { body })).status, 403);
    }
    assert.equal((await h.api("routing", { body: { routing: DEFAULT_ROUTING } })).status, 403);
    const detail = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(detail.ticket.status, "open");
    assert.equal(detail.messages.length, 0);
  } finally { h.close(); }
});

test("wrong teams and other students cannot read or act on a ticket", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    for (const actor of ["staff-faculty", "staff-admin", "student-arjun"]) {
      assert.equal((await h.api(`tickets/${ticket.id}`, { actor })).status, 404);
      assert.equal((await h.api(`tickets/${ticket.id}`, { actor, body: { action: "reply", revision: 0, body: "Trying an unauthorised reply." } })).status, 404);
      const list = await (await h.api("workspace", { actor })).json();
      assert.equal(list.tickets.some((row: { id: string }) => row.id === ticket.id), false);
    }
  } finally { h.close(); }
});

test("preparing a template is private and does not publish or change the request", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    const draft = await h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "draft" } });
    assert.equal(draft.status, 200);
    const result = await draft.json();
    assert.equal(result.sourceLabel, "Sample response template");
    assert.match(result.draft, /official transaction record/);
    const detail = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(detail.messages.length, 0);
    assert.equal(detail.events.length, 1);
    assert.equal(detail.ticket.revision, 0);
  } finally { h.close(); }
});

test("a reviewed staff reply resolves; student reopening requires and preserves a reason", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    assert.equal((await h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "status", revision: 0, status: "resolved" } })).status, 400);
    assert.equal((await h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "reply", revision: 0, status: "resolved", body: "The sample payment record was verified and the simulated discrepancy is resolved." } })).status, 200);
    let detail = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(detail.ticket.status, "resolved");
    assert.equal(detail.messages[0].authorRole, "staff");
    assert.equal(detail.messages[0].authorId, "staff-accounts");
    assert.ok(detail.events.some((event: { label: string }) => event.label.includes("Staff-approved")));
    assert.equal((await h.api(`tickets/${ticket.id}`, { body: { action: "reply", revision: 1, body: "Additional details after closure." } })).status, 409);
    assert.equal((await h.api(`tickets/${ticket.id}`, { body: { action: "reopen", revision: 1, body: "" } })).status, 400);
    assert.equal((await h.api(`tickets/${ticket.id}`, { body: { action: "reopen", revision: 1, body: "The sample balance still shows pending. Please check again." } })).status, 200);
    detail = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(detail.ticket.status, "open");
    assert.equal(detail.messages.length, 2);
    assert.ok(detail.messages.some((message: { body: string }) => message.body.includes("Please check again")));
    assert.equal(detail.ticket.revision, 2);
  } finally { h.close(); }
});

test("signed-in users have separate seeded workspaces and separate tickets", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    const alice = await (await h.api("workspace")).json();
    const bob = await (await h.api("workspace", { user: "workspace-bob" })).json();
    assert.equal((await h.api(`tickets/${ticket.id}`, { user: "workspace-bob", actor: "staff-accounts" })).status, 404);
    const aliceIds = new Set(alice.tickets.map((row: { id: string }) => row.id));
    assert.ok(bob.tickets.every((row: { id: string }) => !aliceIds.has(row.id)));
    assert.equal(h.db.sqlite.prepare("SELECT count(*) AS count FROM workspaces").get()!.count, 2);
    assert.equal((await h.api("workspace")).status, 200); // Repeat access does not re-seed.
    assert.equal(h.db.sqlite.prepare("SELECT count(*) AS count FROM tickets WHERE workspace_id=?").get("workspace-alice")!.count, 7);
  } finally { h.close(); }
});

test("teaching concerns remain restricted to the student author and department HOD", async () => {
  const h = setup();
  try {
    const ticket = await h.create("teaching");
    assert.equal(ticket.assignedTeam, "HOD");
    assert.equal((await h.api(`tickets/${ticket.id}`, { actor: "staff-hod" })).status, 200);
    for (const actor of ["coordinator", "staff-faculty", "student-arjun"]) {
      assert.equal((await h.api(`tickets/${ticket.id}`, { actor })).status, 404);
      const workspace = await (await h.api("workspace", { actor })).json();
      assert.equal(workspace.tickets.some((row: { id: string }) => row.id === ticket.id), false);
    }
    assert.equal((await h.api("routing", { actor: "coordinator", body: { routing: { ...DEFAULT_ROUTING, teaching: "Faculty" } } })).status, 400);
  } finally { h.close(); }
});

function evidence(bytes = "%PDF-1.7\nFictional receipt used in a test.", type = "application/pdf", name = "sample-receipt.pdf") {
  const form = new FormData();
  form.set("file", new File([bytes], name, { type }));
  return form;
}

test("attachments validate contents and inherit ticket and workspace access", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    assert.equal((await h.api(`tickets/${ticket.id}/attachments`, { body: evidence("<html>not a PDF</html>") })).status, 400);
    assert.equal((await h.api(`tickets/${ticket.id}/attachments`, { body: evidence("%PDF-1.7 fake image", "image/png", "bad.png") })).status, 400);
    assert.equal(h.bucket.objects.size, 0);
    const upload = await h.api(`tickets/${ticket.id}/attachments`, { body: evidence() });
    assert.equal(upload.status, 201);
    const attachment = await upload.json();
    const download = await h.api(`attachments/${attachment.id}`, { actor: "staff-accounts" });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "application/pdf");
    assert.match(download.headers.get("content-disposition")!, /^attachment;/);
    assert.match(await download.text(), /Fictional receipt/);
    for (const actor of ["student-arjun", "staff-faculty"]) {
      assert.equal((await h.api(`attachments/${attachment.id}`, { actor })).status, 404);
    }
    assert.equal((await h.api(`attachments/${attachment.id}`, { user: "workspace-bob", actor: "staff-accounts" })).status, 404);
    assert.equal((await h.api(`tickets/${ticket.id}/attachments`, { body: evidence() })).status, 201);
    assert.equal((await h.api(`tickets/${ticket.id}/attachments`, { body: evidence() })).status, 201);
    assert.equal((await h.api(`tickets/${ticket.id}/attachments`, { body: evidence() })).status, 400);
    assert.equal(h.bucket.objects.size, 3);
  } finally { h.close(); }
});

test("coordinator routing changes apply to new tickets without rewriting history", async () => {
  const h = setup();
  try {
    const existing = await h.create();
    assert.equal((await h.api("routing", { actor: "coordinator", body: { routing: { ...DEFAULT_ROUTING, fees: "Administration" } } })).status, 200);
    const next = await h.create();
    assert.equal(next.assignedTeam, "Administration");
    assert.equal(next.assigneeId, "staff-admin");
    const previous = await (await h.api(`tickets/${existing.id}`)).json();
    assert.equal(previous.ticket.assignedTeam, "Accounts");
  } finally { h.close(); }
});

test("cross-origin mutations and unsupported HTTP methods are rejected", async () => {
  const h = setup();
  try {
    assert.equal((await h.api("persona", { body: { actorId: "staff-hod" }, origin: "https://unrelated.test" })).status, 403);
    assert.equal((await h.api("workspace", { method: "DELETE" })).status, 405);
    const response = await h.api("persona", { body: { actorId: "staff-accounts" }, origin: "https://supportdesk.test" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("set-cookie")!, /HttpOnly/);
    assert.match(response.headers.get("set-cookie")!, /Secure/);
  } finally { h.close(); }
});

test("concurrent staff replies cannot overwrite a resolution or publish a stale reply", { timeout: 5000 }, async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    let reached = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    h.db.beforeBatch = async (statements) => {
      if (!statements[0].sql.startsWith("UPDATE tickets")) return;
      reached++;
      if (reached === 2) release();
      await gate;
    };
    const responses = await Promise.all([
      h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "reply", revision: 0, status: "resolved", body: "The first verified outcome is recorded." } }),
      h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "reply", revision: 0, status: "awaiting_student", body: "A competing response requests more details." } }),
    ]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
    const detail = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(detail.messages.length, 1);
    assert.equal(detail.events.length, 2);
    assert.equal(detail.ticket.revision, 1);
  } finally { h.close(); }
});

test("a sequential stale browser form cannot overwrite a more recent staff update", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    assert.equal(ticket.revision, 0);
    const openedForm = await (await h.api(`tickets/${ticket.id}`, { actor: "staff-accounts" })).json();
    assert.equal((await h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "reply", revision: openedForm.ticket.revision, status: "awaiting_student", body: "Please provide the sample transaction date for verification." } })).status, 200);
    const staleResponse = await h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "reply", revision: openedForm.ticket.revision, status: "resolved", body: "This was written from the old form and must not be published." } });
    assert.equal(staleResponse.status, 409);
    const updated = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(updated.ticket.status, "awaiting_student");
    assert.equal(updated.ticket.revision, 1);
    assert.equal(updated.messages.length, 1);
    assert.equal((await h.api(`tickets/${ticket.id}`, { body: { action: "reply", revision: updated.ticket.revision, body: "The sample payment was made yesterday afternoon." } })).status, 200);
    const afterStudent = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(afterStudent.ticket.revision, 2);
    assert.equal(afterStudent.ticket.status, "in_progress");
  } finally { h.close(); }
});

test("mutating actions require a nonnegative safe integer revision", async () => {
  const h = setup();
  try {
    const ticket = await h.create();
    for (const revision of [undefined, null, "0", -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const response = await h.api(`tickets/${ticket.id}`, { actor: "staff-accounts", body: { action: "reply", revision, status: "resolved", body: "Invalid version information must not publish this response." } });
      assert.equal(response.status, 400);
    }
    const detail = await (await h.api(`tickets/${ticket.id}`)).json();
    assert.equal(detail.ticket.revision, 0);
    assert.equal(detail.messages.length, 0);
  } finally { h.close(); }
});
