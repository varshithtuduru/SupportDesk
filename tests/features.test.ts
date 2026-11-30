import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { ACTORS, DEFAULT_ROUTING, makeSampleTickets } from "../lib/domain.ts";
import { handleFeatures, runEscalations, type FeatureContext } from "../lib/desk-features.ts";

class Statement {
  db: Store;
  sql: string;
  values: Array<string | number | null> = [];
  constructor(db: Store, sql: string) { this.db = db; this.sql = sql; }
  bind(...values: Array<string | number | null>) { const next = new Statement(this.db, this.sql); next.values = values; return next; }
  async first<T>() { return (this.db.sqlite.prepare(this.sql).get(...this.values) ?? null) as T | null; }
  async all<T>() { return { success: true, results: this.db.sqlite.prepare(this.sql).all(...this.values) as T[] }; }
  execute() { const result = this.db.sqlite.prepare(this.sql).run(...this.values); return { success: true, results: [], meta: { changes: Number(result.changes) } }; }
  async run() { return this.execute(); }
}
class Store {
  sqlite = new DatabaseSync(":memory:");
  beforeBatch: (() => void) | null = null;
  constructor() {
    this.sqlite.exec("PRAGMA foreign_keys = ON");
    this.sqlite.exec(readFileSync(new URL("../drizzle/0000_curious_clint_barton.sql", import.meta.url), "utf8"));
    this.sqlite.exec(readFileSync(new URL("../drizzle/0002_features.sql", import.meta.url), "utf8"));
  }
  prepare(sql: string) { return new Statement(this, sql); }
  async batch(statements: Statement[]) {
    if (this.beforeBatch) { const callback = this.beforeBatch; this.beforeBatch = null; callback(); }
    this.sqlite.exec("BEGIN");
    try { const result = statements.map(statement => statement.execute()); this.sqlite.exec("COMMIT"); return result; }
    catch (error) { this.sqlite.exec("ROLLBACK"); throw error; }
  }
}
const now = "2026-11-30T10:00:00.000Z";
function setup() {
  const db = new Store();
  for (const workspace of ["alice", "bob"]) {
    db.sqlite.prepare("INSERT INTO workspaces(id,routing_json,next_ref,created_at) VALUES(?,?,?,?)").run(workspace, JSON.stringify(DEFAULT_ROUTING), 1050, now);
    for (const ticket of makeSampleTickets(now)) {
      const id = `${workspace}-${ticket.category}`;
      db.sqlite.prepare("INSERT INTO tickets(id,workspace_id,reference,title,description,category,department,subject,priority,status,assigned_team,assignee_id,created_by_id,created_at,updated_at,due_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, workspace, ticket.reference, ticket.title, ticket.description, ticket.category, ticket.department, ticket.subject, ticket.priority, ticket.status, ticket.assignedTeam, ticket.assigneeId, ticket.createdById, ticket.createdAt, ticket.updatedAt, ticket.dueAt);
      db.sqlite.prepare("INSERT INTO events(id,ticket_id,label,actor_name,created_at) VALUES(?,?,?,?,?)").run(`${id}-event`, id, "Request created", "Demo setup", now);
    }
  }
  async function api(path: string, actorId = "student-maya", body?: unknown, workspaceId = "alice", extra: { method?: string; origin?: string } = {}) {
    const context: FeatureContext = { db: db as unknown as D1Database, workspaceId, actor: ACTORS.find(actor => actor.id === actorId)!, actors: ACTORS, routing: DEFAULT_ROUTING, viewerName: "Test visitor", mode: "demo" };
    const request = new Request(`https://desk.test/api/${path}`, { method: extra.method ?? (body === undefined ? "GET" : "POST"), headers: { "content-type": "application/json", ...(extra.origin ? { origin: extra.origin } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return await handleFeatures(request, context);
  }
  return { db, api, close: () => db.sqlite.close() };
}

test("notifications reflect ticket access and independent read state", async () => {
  const h = setup();
  try {
    const initial = await (await h.api("notifications"))!.json();
    assert.equal(initial.unread, 5);
    assert.equal(initial.notifications.length, 5);
    assert.ok(initial.notifications.every((item: { ticketId: string }) => item.ticketId.startsWith("alice-") && item.ticketId !== "alice-academics"));
    assert.equal((await h.api("notifications", "student-maya", { action: "read", id: "alice-academics-event" }))!.status, 404);
    assert.equal((await h.api("notifications", "student-maya", { action: "read", id: "bob-fees-event" }))!.status, 404);
    assert.equal((await h.api("notifications", "student-maya", { action: "read", id: "alice-fees-event" }))!.status, 200);
    assert.equal((await (await h.api("notifications"))!.json()).unread, 4);
    assert.equal((await (await h.api("notifications", "staff-accounts"))!.json()).unread, 1);
    await h.api("notifications", "student-maya", { action: "read-all" });
    assert.equal((await (await h.api("notifications"))!.json()).unread, 0);
    const readCount = h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM notification_reads WHERE actor_id='student-maya'").get()!.n;
    assert.equal(readCount, 5);
    const coordinator = await (await h.api("notifications", "coordinator"))!.json();
    assert.ok(coordinator.notifications.every((item: { ticketId: string }) => item.ticketId !== "alice-teaching"));
  } finally { h.close(); }
});

test("internal notes are staff-only, workspace-scoped, and absent from public events", async () => {
  const h = setup();
  try {
    const path = "tickets/alice-fees/notes";
    assert.equal((await h.api(path))!.status, 403);
    assert.equal((await h.api(path, "student-maya", { body: "A private note" }))!.status, 403);
    assert.equal((await h.api(path, "staff-faculty"))!.status, 404);
    const before = h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get()!.n;
    const response = await h.api(path, "staff-accounts", { body: "Verify the record before responding." });
    assert.equal(response!.status, 201);
    const data = await (await h.api(path, "staff-accounts"))!.json();
    assert.equal(data.notes.length, 1);
    assert.equal(data.notes[0].authorName, "Priya Sharma");
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get()!.n, before);
    assert.equal((await h.api("tickets/bob-fees/notes", "staff-accounts"))!.status, 404);
    assert.equal((await h.api(path, "staff-accounts", { body: "tiny" }))!.status, 400);
    assert.equal((await h.api("tickets/alice-teaching/notes", "coordinator"))!.status, 404);
    assert.equal((await h.api("tickets/alice-teaching/notes", "staff-hod", { body: "Restricted HOD review note." }))!.status, 201);
  } finally { h.close(); }
});

test("read-all does not mark a ticket after its ownership permissions change", async () => {
  const h = setup();
  try {
    h.db.beforeBatch = () => h.db.sqlite.prepare("UPDATE tickets SET created_by_id='student-arjun',revision=revision+1 WHERE id='alice-fees'").run();
    assert.equal((await h.api("notifications", "student-maya", { action: "read-all" }))!.status, 200);
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM notification_reads WHERE event_id='alice-fees-event'").get()!.n, 0);
  } finally { h.close(); }
});

test("only the owning student can rate a resolved request with a valid score", async () => {
  const h = setup();
  try {
    const path = "tickets/alice-labs/rating";
    assert.equal((await (await h.api(path))!.json()).rating, null);
    assert.equal((await h.api(path, "student-arjun", { score: 4 }))!.status, 404);
    assert.equal((await h.api(path, "staff-lab", { score: 4 }))!.status, 403);
    assert.equal((await h.api("tickets/alice-fees/rating", "student-maya", { score: 4 }))!.status, 409);
    for (const score of [0, 6, 2.5, "5"]) assert.equal((await h.api(path, "student-maya", { score }))!.status, 400);
    assert.equal((await h.api(path, "student-maya", { score: 4, comment: "Thanks for the update." }))!.status, 200);
    const saved = await (await h.api(path, "staff-lab"))!.json();
    assert.deepEqual(saved.rating, { score: 4, comment: "Thanks for the update." });
    await h.api(path, "student-maya", { score: 5, comment: "Updated feedback." });
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM ticket_ratings").get()!.n, 1);
    assert.equal(h.db.sqlite.prepare("SELECT revision FROM tickets WHERE id='alice-labs'").get()!.revision, 0);
  } finally { h.close(); }
});

test("knowledge articles support scoped publishing without exposing drafts", async () => {
  const h = setup();
  try {
    const body = { title: "How to request a certificate", category: "certificates", body: "Contact the administration with the type and purpose of your certificate.", published: false };
    assert.equal((await h.api("articles", "student-maya", body))!.status, 403);
    assert.equal((await h.api("articles", "staff-admin", body))!.status, 403);
    const created = await (await h.api("articles", "coordinator", body))!.json();
    assert.equal(created.article.published, false);
    assert.equal((await (await h.api("articles"))!.json()).articles.length, 0);
    assert.equal((await (await h.api("articles", "staff-admin"))!.json()).articles.length, 0);
    assert.equal((await (await h.api("articles", "coordinator"))!.json()).articles.length, 1);
    assert.equal((await h.api("articles", "coordinator", { ...body, id: created.article.id, published: true }, "bob"))!.status, 404);
    await h.api("articles", "coordinator", { ...body, id: created.article.id, published: true });
    assert.equal((await (await h.api("articles"))!.json()).articles[0].published, true);
    await h.api("articles", "coordinator", { ...body, id: created.article.id, published: false });
    assert.equal((await (await h.api("articles"))!.json()).articles.length, 0);
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM knowledge_articles").get()!.n, 1);
    assert.equal((await h.api("articles", "coordinator", { ...body, published: "true" }))!.status, 400);
    assert.equal((await h.api("articles", "coordinator", { ...body, category: "toString" }))!.status, 400);
  } finally { h.close(); }
});

test("reports and CSV include only permitted tickets and escape spreadsheet formulas", async () => {
  const h = setup();
  try {
    assert.equal((await h.api("reports"))!.status, 403);
    assert.equal((await h.api("reports.csv"))!.status, 403);
    await h.api("tickets/alice-labs/rating", "student-maya", { score: 4 });
    const report = await (await h.api("reports", "coordinator"))!.json();
    assert.equal(report.summary.total, 5);
    assert.equal(report.summary.resolved, 1);
    assert.equal(report.summary.avgResolutionHours, 94);
    assert.equal(report.summary.avgRating, 4);
    assert.ok(!report.byCategory.some((row: { category: string }) => row.category === "teaching"));
    const staffReport = await (await h.api("reports", "staff-accounts"))!.json();
    assert.equal(staffReport.summary.total, 1);
    assert.equal(staffReport.summary.avgRating, null);
    h.db.sqlite.prepare("UPDATE tickets SET title=? WHERE id='alice-fees'").run('  =HYPERLINK("https://example.test")');
    const csvResponse = await h.api("reports.csv", "staff-accounts");
    assert.equal(csvResponse!.headers.get("content-type"), "text/csv; charset=utf-8");
    const csv = await csvResponse!.text();
    assert.ok(csv.includes('"\'  =HYPERLINK(""https://example.test"")"'));
    assert.ok(!csv.includes("classroom feedback"));
    assert.equal(csv.trim().split("\r\n").length, 2);
  } finally { h.close(); }
});

test("manage validates revisions, coordinator-only team changes, and eligible assignees", async () => {
  const h = setup();
  try {
    const path = "tickets/alice-fees/manage";
    assert.equal((await h.api(path, "student-maya", { revision: 0, priority: "normal" }))!.status, 403);
    assert.equal((await h.api(path, "staff-accounts", { priority: "normal" }))!.status, 400);
    assert.equal((await h.api(path, "staff-accounts", { revision: 2, priority: "normal" }))!.status, 409);
    assert.equal((await h.api(path, "staff-accounts", { revision: 0, assignedTeam: "Faculty" }))!.status, 403);
    assert.equal((await h.api(path, "staff-accounts", { revision: 0, assigneeId: "staff-faculty" }))!.status, 400);
    assert.equal((await h.api(path, "staff-accounts", { revision: 0, assigneeId: "student-maya" }))!.status, 400);
    assert.equal((await h.api(path, "staff-accounts", { revision: 0, priority: "normal" }))!.status, 200);
    const changed = h.db.sqlite.prepare("SELECT * FROM tickets WHERE id='alice-fees'").get()!;
    assert.equal(changed.revision, 1);
    assert.equal(changed.priority, "normal");
    assert.equal(changed.due_at, "2026-12-02T04:00:00.000Z");
    assert.equal((await h.api(path, "coordinator", { revision: 1, assignedTeam: "Faculty", assigneeId: "staff-faculty" }))!.status, 200);
    assert.equal((await h.api("tickets/alice-fees/notes", "staff-accounts"))!.status, 404);
    assert.equal((await h.api("tickets/alice-fees/notes", "staff-faculty"))!.status, 200);
    assert.equal((await h.api("tickets/alice-teaching/manage", "coordinator", { revision: 0, assignedTeam: "Faculty" }))!.status, 404);
    assert.equal((await h.api("tickets/alice-teaching/manage", "staff-hod", { revision: 0, assignedTeam: "Faculty" }))!.status, 403);
    assert.equal((await h.api("tickets/alice-labs/manage", "staff-lab", { revision: 0, priority: "urgent" }))!.status, 409);
  } finally { h.close(); }
});

test("a concurrent reassignment prevents stale manage writes and audit events", async () => {
  const h = setup();
  try {
    const before = h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM events WHERE ticket_id='alice-fees'").get()!.n;
    h.db.beforeBatch = () => h.db.sqlite.prepare("UPDATE tickets SET revision=revision+1,assigned_team='Faculty',assignee_id='staff-faculty' WHERE id='alice-fees'").run();
    const response = await h.api("tickets/alice-fees/manage", "staff-accounts", { revision: 0, priority: "normal" });
    assert.equal(response!.status, 409);
    assert.equal(h.db.sqlite.prepare("SELECT priority FROM tickets WHERE id='alice-fees'").get()!.priority, "urgent");
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM events WHERE ticket_id='alice-fees'").get()!.n, before);
  } finally { h.close(); }
});

test("escalations are once per deadline, workspace-scoped, and preserve access", async () => {
  const h = setup();
  try {
    const db = h.db as unknown as D1Database;
    assert.equal(await runEscalations(db, "alice", now), 1);
    assert.equal(await runEscalations(db, "alice", now), 0);
    const fee = h.db.sqlite.prepare("SELECT escalated,revision,assigned_team FROM tickets WHERE id='alice-fees'").get()!;
    assert.equal(fee.escalated, 1);
    assert.equal(fee.revision, 1);
    assert.equal(fee.assigned_team, "Accounts");
    assert.equal(h.db.sqlite.prepare("SELECT escalated FROM tickets WHERE id='bob-fees'").get()!.escalated, 0);
    h.db.sqlite.prepare("UPDATE tickets SET due_at=?,revision=revision+1 WHERE id='alice-teaching'").run("2026-11-29T10:00:00.000Z");
    assert.equal(await runEscalations(db, "alice", now), 1);
    const coordinator = await (await h.api("notifications", "coordinator"))!.json();
    assert.ok(coordinator.notifications.every((item: { ticketId: string }) => item.ticketId !== "alice-teaching"));
    const hod = await (await h.api("notifications", "staff-hod"))!.json();
    assert.ok(hod.notifications.some((item: { label: string }) => item.label.includes("supervisor attention")));
    h.db.sqlite.prepare("UPDATE tickets SET due_at=?,revision=revision+1,escalated=0 WHERE id='alice-fees'").run("2026-11-30T09:00:00.000Z");
    assert.equal(await runEscalations(db, "alice", now), 1);
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM escalation_log WHERE ticket_id='alice-fees'").get()!.n, 2);
    await assert.rejects(() => runEscalations(db, "alice", "not-a-date"), /timestamp/);
  } finally { h.close(); }
});

test("resolution racing escalation prevents the flag, log, and event", async () => {
  const h = setup();
  try {
    h.db.beforeBatch = () => h.db.sqlite.prepare("UPDATE tickets SET status='resolved',revision=revision+1 WHERE id='alice-fees'").run();
    assert.equal(await runEscalations(h.db as unknown as D1Database, "alice", now), 0);
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM escalation_log").get()!.n, 0);
    assert.equal(h.db.sqlite.prepare("SELECT escalated FROM tickets WHERE id='alice-fees'").get()!.escalated, 0);
  } finally { h.close(); }
});

test("returning to an already escalated priority preserves the escalation flag", async () => {
  const h = setup();
  try {
    await runEscalations(h.db as unknown as D1Database, "alice", now);
    assert.equal((await h.api("tickets/alice-fees/manage", "staff-accounts", { revision: 1, priority: "normal" }))!.status, 200);
    assert.equal(h.db.sqlite.prepare("SELECT escalated FROM tickets WHERE id='alice-fees'").get()!.escalated, 0);
    assert.equal((await h.api("tickets/alice-fees/manage", "staff-accounts", { revision: 2, priority: "urgent" }))!.status, 200);
    assert.equal(h.db.sqlite.prepare("SELECT escalated FROM tickets WHERE id='alice-fees'").get()!.escalated, 1);
    assert.equal(await runEscalations(h.db as unknown as D1Database, "alice", now), 0);
  } finally { h.close(); }
});

test("unsupported routes, methods, and cross-origin mutations are handled", async () => {
  const h = setup();
  try {
    assert.equal(await h.api("workspace"), null);
    assert.equal((await h.api("articles", "coordinator", undefined, "alice", { method: "DELETE" }))!.status, 405);
    assert.equal((await h.api("notifications", "student-maya", { action: "read-all" }, "alice", { origin: "https://other.test" }))!.status, 403);
    assert.equal((await h.api("reports", "coordinator", {}))!.status, 405);
    assert.equal((await h.api("tickets/alice-fees/manage", "staff-accounts"))!.status, 405);
  } finally { h.close(); }
});
