import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApplication } from "../lib/application.ts";
import { LocalDatabase, FileBucket } from "../lib/local-storage.ts";

const ORIGIN = "http://127.0.0.1:5173";
const PASSWORD = "integration test password";
const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
type Options = { cookie?: string; body?: unknown; form?: FormData };

function fixture(t: { after: (fn: () => void) => void }) {
  const temporaryRoot = resolve(tmpdir());
  const directory = mkdtempSync(join(temporaryRoot, "supportdesk-application-"));
  let db = new LocalDatabase(directory, MIGRATIONS);
  let bucket = new FileBucket(join(directory, "uploads"));
  let app = createApplication(db, bucket, {});
  t.after(() => {
    db.sqlite.close();
    const target = resolve(directory);
    assert.equal(dirname(target), temporaryRoot);
    assert.ok(basename(target).startsWith("supportdesk-application-"));
    rmSync(target, { recursive: true, force: true });
  });
  async function raw(path: string, options: Options = {}) {
    const method = options.body !== undefined || options.form ? "POST" : "GET";
    const headers = new Headers({ origin: ORIGIN });
    if (options.cookie) headers.set("cookie", options.cookie);
    if (options.body !== undefined) headers.set("content-type", "application/json");
    return app.handle(new Request(`${ORIGIN}${path}`, { method, headers, body: options.form ?? (options.body === undefined ? undefined : JSON.stringify(options.body)) }));
  }
  async function api(path: string, options: Options = {}) {
    const response = await raw(path, options);
    const body = await response.json();
    return { status: response.status, body, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
  }
  async function coordinator() {
    const result = await api("/api/auth/setup", { body: { name: "Campus Coordinator", email: "coordinator@campus.test", password: PASSWORD } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result;
  }
  async function student(email = "maya@campus.test") {
    const result = await api("/api/auth/register", { body: { name: "Maya Iyer", email, department: "CSE", password: PASSWORD } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result;
  }
  async function staff(coordinatorCookie: string, team = "Accounts", department = "ALL") {
    const invitation = await api("/api/admin/users", { cookie: coordinatorCookie, body: { action: "invite", name: `${team} Officer`, email: `${team.replace(/\s/g, "")}@campus.test`, role: "staff", team, department } });
    assert.equal(invitation.status, 201, JSON.stringify(invitation.body));
    const result = await api("/api/auth/accept-invite", { body: { code: invitation.body.code, password: PASSWORD } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result;
  }
  async function ticket(cookie: string, category = "fees") {
    const result = await api("/api/tickets", { cookie, body: { title: `${category} support request`, description: `Please help review this ${category} request with the responsible campus staff member.`, category, department: "CSE", subject: "", priority: "normal" } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.ticket;
  }
  return {
    api, raw, coordinator, student, staff, ticket,
    database: () => db,
    maintenance: () => app.runMaintenance(),
    restart() { db.sqlite.close(); db = new LocalDatabase(directory, MIGRATIONS); bucket = new FileBucket(join(directory, "uploads")); app = createApplication(db, bucket, {}); },
  };
}

test("real accounts route requests to real staff, keep notes private, and complete a reviewed resolution", async t => {
  const f = fixture(t);
  const coordinator = await f.coordinator();
  const student = await f.student();
  const otherStudent = await f.student("arjun@campus.test");
  const accounts = await f.staff(coordinator.cookie);
  const workspace = await f.api("/api/workspace", { cookie: student.cookie });
  assert.equal(workspace.status, 200);
  assert.equal(workspace.body.mode, "accounts");
  assert.equal(workspace.body.tickets.length, 0);
  assert.equal(workspace.body.actor.id, student.body.user.id);
  assert.ok(workspace.body.actors.every((actor: { id: string }) => !actor.id.startsWith("staff-")));
  const ticket = await f.ticket(student.cookie);
  assert.equal(ticket.assignedTeam, "Accounts");
  assert.equal(ticket.assigneeId, accounts.body.user.id);
  assert.equal(ticket.createdById, student.body.user.id);
  assert.equal((await f.api("/api/persona", { cookie: student.cookie, body: { actorId: accounts.body.user.id } })).status, 403);
  assert.equal((await f.api(`/api/tickets/${ticket.id}`, { cookie: otherStudent.cookie })).status, 404);
  assert.equal((await f.api(`/api/tickets/${ticket.id}`, { cookie: student.cookie, body: { action: "reply", revision: ticket.revision, body: "I declare it resolved", status: "resolved" } })).status, 403);
  const note = "Internal reconciliation note: investigate the duplicate ledger entry.";
  assert.equal((await f.api(`/api/tickets/${ticket.id}/notes`, { cookie: accounts.cookie, body: { body: note } })).status, 201);
  assert.equal((await f.api(`/api/tickets/${ticket.id}/notes`, { cookie: student.cookie })).status, 403);
  const privateNotes = await f.api(`/api/tickets/${ticket.id}/notes`, { cookie: accounts.cookie });
  assert.equal(privateNotes.body.notes[0].body, note);
  const studentView = await f.api(`/api/tickets/${ticket.id}`, { cookie: student.cookie });
  assert.ok(!JSON.stringify(studentView.body).includes(note));
  assert.equal(studentView.body.messages.length, 0);
  const draft = await f.api(`/api/tickets/${ticket.id}`, { cookie: accounts.cookie, body: { action: "draft" } });
  assert.equal(draft.status, 200);
  assert.ok(draft.body.draft.length > 20);
  assert.equal((await f.api(`/api/tickets/${ticket.id}`, { cookie: student.cookie })).body.messages.length, 0);
  assert.equal((await f.api(`/api/tickets/${ticket.id}/rating`, { cookie: student.cookie, body: { score: 5, comment: "Thanks" } })).status, 409);
  const response = "I reviewed the ledger and your submitted evidence. The duplicate entry has been corrected.";
  assert.equal((await f.api(`/api/tickets/${ticket.id}`, { cookie: accounts.cookie, body: { action: "reply", revision: ticket.revision, body: response, status: "resolved" } })).status, 200);
  const resolved = await f.api(`/api/tickets/${ticket.id}`, { cookie: student.cookie });
  assert.equal(resolved.body.ticket.status, "resolved");
  assert.equal(resolved.body.messages[0].body, response);
  assert.equal(resolved.body.messages[0].authorId, accounts.body.user.id);
  assert.equal((await f.api(`/api/tickets/${ticket.id}/rating`, { cookie: student.cookie, body: { score: 5, comment: "Clear response" } })).status, 200);
  assert.equal((await f.api(`/api/tickets/${ticket.id}/rating`, { cookie: accounts.cookie, body: { score: 1 } })).status, 403);
  assert.equal((await f.api(`/api/tickets/${ticket.id}/rating`, { cookie: otherStudent.cookie })).status, 404);
  assert.equal((await f.api("/api/reports", { cookie: accounts.cookie })).body.summary.avgRating, 5);
  assert.equal((await f.api("/api/auth/logout", { cookie: accounts.cookie, body: {} })).status, 200);
  assert.equal((await f.api("/api/workspace", { cookie: accounts.cookie })).status, 401);
  assert.equal((await f.api(`/api/tickets/${ticket.id}/notes`, { cookie: accounts.cookie })).status, 401);
});

test("notifications, reports, teaching complaints and escalation retain current account scope", async t => {
  const f = fixture(t);
  const coordinator = await f.coordinator();
  const student = await f.student();
  const otherStudent = await f.student("arjun@campus.test");
  const accounts = await f.staff(coordinator.cookie);
  const faculty = await f.staff(coordinator.cookie, "Faculty", "CSE");
  const hod = await f.staff(coordinator.cookie, "HOD", "CSE");
  const fees = await f.ticket(student.cookie, "fees");
  const academics = await f.ticket(student.cookie, "academics");
  const teaching = await f.ticket(student.cookie, "teaching");
  assert.equal(academics.assigneeId, faculty.body.user.id);
  assert.equal(teaching.assigneeId, hod.body.user.id);
  assert.equal((await f.api(`/api/tickets/${teaching.id}`, { cookie: coordinator.cookie })).status, 404);
  assert.equal((await f.api(`/api/tickets/${teaching.id}`, { cookie: faculty.cookie })).status, 404);
  assert.equal((await f.api(`/api/tickets/${teaching.id}`, { cookie: hod.cookie })).status, 200);
  assert.equal((await f.api(`/api/tickets/${fees.id}`, { cookie: faculty.cookie })).status, 404);
  const notices = await f.api("/api/notifications", { cookie: accounts.cookie });
  assert.equal(notices.body.notifications.length, 1);
  assert.equal(notices.body.notifications[0].ticketId, fees.id);
  assert.equal((await f.api("/api/notifications", { cookie: otherStudent.cookie })).body.notifications.length, 0);
  assert.equal((await f.api("/api/notifications", { cookie: otherStudent.cookie, body: { action: "read", id: notices.body.notifications[0].id } })).status, 404);
  assert.equal((await f.api("/api/notifications", { cookie: accounts.cookie, body: { action: "read-all" } })).status, 200);
  assert.equal((await f.api("/api/notifications", { cookie: accounts.cookie })).body.unread, 0);
  assert.equal((await f.api("/api/notifications", { cookie: student.cookie })).body.unread, 3);
  assert.equal((await f.api("/api/reports", { cookie: student.cookie })).status, 403);
  assert.equal((await f.api("/api/reports", { cookie: coordinator.cookie })).body.summary.total, 2);
  assert.equal((await f.api("/api/reports", { cookie: accounts.cookie })).body.summary.total, 1);
  const csv = await f.raw("/api/reports.csv", { cookie: accounts.cookie });
  const exported = await csv.text();
  assert.match(csv.headers.get("content-type")!, /text\/csv/);
  assert.ok(exported.includes(fees.reference));
  assert.ok(!exported.includes(academics.reference));
  assert.ok(!exported.includes(teaching.reference));
  f.database().sqlite.prepare("UPDATE tickets SET due_at=? WHERE id=?").run(new Date(Date.now() - 60_000).toISOString(), fees.id);
  assert.equal(await f.maintenance(), 1);
  assert.equal(await f.maintenance(), 0);
  assert.equal((await f.api("/api/reports", { cookie: accounts.cookie })).body.summary.overdue, 1);
  const overdue = await f.api(`/api/tickets/${fees.id}`, { cookie: accounts.cookie });
  assert.equal(overdue.body.ticket.escalated, 1);
  assert.equal(overdue.body.ticket.assignedTeam, "Accounts");
  assert.equal((await f.api("/api/notifications", { cookie: accounts.cookie })).body.unread, 1);
});

test("optional AI is disabled gracefully and published knowledge visibility is enforced", async t => {
  const f = fixture(t);
  const coordinator = await f.coordinator();
  const student = await f.student();
  const accounts = await f.staff(coordinator.cookie);
  const ticket = await f.ticket(student.cookie);
  const workspace = await f.api("/api/workspace", { cookie: accounts.cookie });
  assert.deepEqual(workspace.body.ai, { enabled: false, provider: "none", model: null });
  const disabled = await f.api(`/api/tickets/${ticket.id}`, { cookie: accounts.cookie, body: { action: "ai-draft" } });
  assert.equal(disabled.status, 503);
  assert.match(disabled.body.error, /not configured/i);
  assert.equal((await f.api(`/api/tickets/${ticket.id}`, { cookie: student.cookie, body: { action: "ai-draft" } })).status, 403);
  const original = await f.api(`/api/tickets/${ticket.id}`, { cookie: student.cookie });
  assert.equal(original.body.ticket.revision, 0);
  assert.equal(original.body.messages.length, 0);
  const article = { title: "Fee reconciliation guidance", category: "fees", body: "Provide the payment receipt for an accounts officer to verify against the campus ledger.", published: false };
  assert.equal((await f.api("/api/articles", { cookie: student.cookie, body: article })).status, 403);
  const created = await f.api("/api/articles", { cookie: coordinator.cookie, body: article });
  assert.equal(created.status, 201);
  assert.equal((await f.api("/api/articles", { cookie: student.cookie })).body.articles.length, 0);
  assert.equal((await f.api("/api/articles", { cookie: coordinator.cookie })).body.articles.length, 1);
  assert.equal((await f.api("/api/articles", { cookie: coordinator.cookie, body: { ...article, id: created.body.article.id, published: true } })).status, 200);
  assert.equal((await f.api("/api/articles", { cookie: student.cookie })).body.articles.length, 1);
});

test("accounts, sessions, tickets and protected evidence persist after application restart", async t => {
  const f = fixture(t);
  const coordinator = await f.coordinator();
  const student = await f.student();
  const otherStudent = await f.student("arjun@campus.test");
  const accounts = await f.staff(coordinator.cookie);
  const ticket = await f.ticket(student.cookie);
  const bytes = new TextEncoder().encode("%PDF-1.7\nSupportDesk integration fixture\n%%EOF");
  const form = new FormData();
  form.set("file", new File([bytes], "receipt.pdf", { type: "application/pdf" }));
  const uploaded = await f.api(`/api/tickets/${ticket.id}/attachments`, { cookie: student.cookie, form });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  f.restart();
  assert.equal((await f.api("/api/auth/session", { cookie: student.cookie })).body.user.id, student.body.user.id);
  assert.equal((await f.api("/api/auth/session")).body.setupRequired, false);
  const detail = await f.api(`/api/tickets/${ticket.id}`, { cookie: accounts.cookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.ticket.assigneeId, accounts.body.user.id);
  assert.equal(detail.body.attachments[0].name, "receipt.pdf");
  const download = await f.raw(`/api/attachments/${uploaded.body.id}`, { cookie: student.cookie });
  assert.equal(download.status, 200);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes);
  assert.match(download.headers.get("content-disposition")!, /attachment/);
  assert.equal((await f.raw(`/api/attachments/${uploaded.body.id}`, { cookie: otherStudent.cookie })).status, 404);
  assert.equal((await f.raw(`/api/attachments/${uploaded.body.id}`)).status, 401);
  assert.equal((await f.api("/api/workspace", { cookie: student.cookie })).body.tickets.length, 1);
});
