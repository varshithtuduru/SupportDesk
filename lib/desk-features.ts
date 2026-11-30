import { CATEGORY_INFO, TEAMS, canAccessTicket, canManageTicket, nextDueAt, type Actor, type Category, type Ticket, type Team, type Priority } from "./domain.ts";

export type FeatureContext = {
  db: D1Database;
  workspaceId: string;
  actor: Actor;
  actors: Actor[];
  routing: Record<Category, string>;
  viewerName: string;
  mode: string;
};
type StoredTicket = Ticket & { revision: number; escalated: number };
const ticketFields = `id,reference,title,description,category,department,subject,priority,status,assigned_team AS assignedTeam,assignee_id AS assigneeId,created_by_id AS createdById,created_at AS createdAt,updated_at AS updatedAt,due_at AS dueAt,revision,escalated`;
class FeatureError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
function fail(status: number, message: string): never { throw new FeatureError(status, message); }
function staff(c: FeatureContext) { if (c.actor.role === "student") fail(403, "This feature is available to authorised staff only."); }
function coordinator(c: FeatureContext) { if (c.actor.role !== "coordinator") fail(403, "Only the coordinator can manage knowledge articles."); }
async function input(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 25000) fail(413, "The request is too large.");
  let value: unknown;
  try { value = JSON.parse(text); } catch { fail(400, "Send valid JSON request details."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, "Send an object containing the request details.");
  return value as Record<string, unknown>;
}
function textField(value: unknown, name: string, min: number, max: number): string {
  if (typeof value !== "string") fail(400, `Enter ${name} as text.`);
  const result = value.trim();
  if (result.length < min || result.length > max) fail(400, `${name} must contain ${min} to ${max} characters.`);
  return result;
}
async function loadTicket(c: FeatureContext, id: string): Promise<StoredTicket> {
  const ticket = await c.db.prepare(`SELECT ${ticketFields} FROM tickets WHERE id=? AND workspace_id=?`).bind(id, c.workspaceId).first<StoredTicket>();
  if (!ticket || !canAccessTicket(c.actor, ticket)) fail(404, "Request not found or unavailable to this profile.");
  return ticket;
}
async function visibleTickets(c: FeatureContext): Promise<StoredTicket[]> {
  const rows = await c.db.prepare(`SELECT ${ticketFields} FROM tickets WHERE workspace_id=? ORDER BY created_at DESC`).bind(c.workspaceId).all<StoredTicket>();
  return rows.results.filter(ticket => canAccessTicket(c.actor, ticket));
}

type Notification = { id: string; ticketId: string; reference: string; label: string; createdAt: string; read: boolean; revision: number };
async function visibleNotifications(c: FeatureContext): Promise<Notification[]> {
  const tickets = new Map((await visibleTickets(c)).map(ticket => [ticket.id, ticket]));
  const rows = await c.db.prepare(`SELECT e.id,e.ticket_id AS ticketId,e.label,e.created_at AS createdAt,CASE WHEN nr.event_id IS NULL THEN 0 ELSE 1 END AS isRead FROM events e JOIN tickets t ON t.id=e.ticket_id LEFT JOIN notification_reads nr ON nr.event_id=e.id AND nr.workspace_id=? AND nr.actor_id=? WHERE t.workspace_id=? ORDER BY e.created_at DESC,e.id DESC`).bind(c.workspaceId, c.actor.id, c.workspaceId).all<{ id: string; ticketId: string; label: string; createdAt: string; isRead: number }>();
  return rows.results.filter(row => tickets.has(row.ticketId)).map(row => ({ id: row.id, ticketId: row.ticketId, reference: tickets.get(row.ticketId)!.reference, label: row.label, createdAt: row.createdAt, read: Boolean(row.isRead), revision: tickets.get(row.ticketId)!.revision }));
}
async function notifications(request: Request, c: FeatureContext) {
  const rows = await visibleNotifications(c);
  if (request.method === "GET") return json({ notifications: rows.map(row => ({ id: row.id, ticketId: row.ticketId, reference: row.reference, label: row.label, createdAt: row.createdAt, read: row.read })), unread: rows.filter(row => !row.read).length });
  const data = await input(request);
  if (data.action !== "read" && data.action !== "read-all") fail(400, "Choose read or read-all.");
  const selected = data.action === "read-all" ? rows : rows.filter(row => row.id === data.id);
  if (data.action === "read" && selected.length === 0) fail(404, "Notification not found or unavailable to this profile.");
  const now = new Date().toISOString();
  // The source list is filtered by both workspace and current ticket access.
  // Marking every notification does not mark inaccessible events.
  const statements = selected.filter(row => !row.read).map(row => c.db.prepare(`INSERT OR IGNORE INTO notification_reads(workspace_id,actor_id,event_id,read_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM tickets WHERE id=? AND workspace_id=? AND revision=?)`).bind(c.workspaceId, c.actor.id, row.id, now, row.ticketId, c.workspaceId, row.revision));
  // Keep each D1 batch bounded for workspaces with a long activity history.
  for (let start = 0; start < statements.length; start += 50) await c.db.batch(statements.slice(start, start + 50));
  return json({ ok: true });
}

async function notes(request: Request, c: FeatureContext, ticket: StoredTicket) {
  staff(c);
  if (!canManageTicket(c.actor, ticket)) fail(403, "You cannot add internal notes to this request.");
  if (request.method === "GET") {
    const result = await c.db.prepare("SELECT id,body,author_name AS authorName,created_at AS createdAt FROM internal_notes WHERE ticket_id=? ORDER BY created_at,id").bind(ticket.id).all();
    return json({ notes: result.results });
  }
  const data = await input(request);
  const note = { id: crypto.randomUUID(), body: textField(data.body, "The note", 5, 4000), authorName: c.actor.name, createdAt: new Date().toISOString() };
  const result = await c.db.prepare(`INSERT INTO internal_notes(id,ticket_id,author_id,author_name,body,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM tickets WHERE id=? AND workspace_id=? AND revision=?)`).bind(note.id, ticket.id, c.actor.id, note.authorName, note.body, note.createdAt, ticket.id, c.workspaceId, ticket.revision).run();
  if (!result.meta.changes) fail(409, "This request changed. Refresh before adding your note.");
  // Internal note content and existence are deliberately absent from public events.
  return json({ note }, 201);
}

async function rating(request: Request, c: FeatureContext, ticket: StoredTicket) {
  if (request.method === "GET") {
    const value = await c.db.prepare("SELECT score,comment FROM ticket_ratings WHERE ticket_id=?").bind(ticket.id).first();
    return json({ rating: value });
  }
  if (c.actor.role !== "student" || ticket.createdById !== c.actor.id) fail(403, "Only the student who submitted this request can rate it.");
  if (ticket.status !== "resolved") fail(409, "Rate the request after staff have resolved it.");
  const data = await input(request);
  if (typeof data.score !== "number" || !Number.isInteger(data.score) || data.score < 1 || data.score > 5) fail(400, "Choose a rating from 1 to 5.");
  const comment = textField(data.comment ?? "", "The comment", 0, 1000);
  const result = await c.db.prepare(`INSERT INTO ticket_ratings(ticket_id,author_id,score,comment,updated_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM tickets WHERE id=? AND workspace_id=? AND revision=? AND status='resolved' AND created_by_id=?) ON CONFLICT(ticket_id) DO UPDATE SET score=excluded.score,comment=excluded.comment,updated_at=excluded.updated_at`).bind(ticket.id, c.actor.id, data.score, comment, new Date().toISOString(), ticket.id, c.workspaceId, ticket.revision, c.actor.id).run();
  if (!result.meta.changes) fail(409, "This request changed. Refresh before saving your rating.");
  return json({ rating: { score: data.score, comment } });
}

type ArticleRow = { id: string; title: string; category: Category; body: string; published: number; updatedAt: string };
const articleFields = "id,title,category,body,published,updated_at AS updatedAt";
async function articles(request: Request, c: FeatureContext) {
  if (request.method === "GET") {
    const rows = await c.db.prepare(`SELECT ${articleFields} FROM knowledge_articles WHERE workspace_id=?${c.actor.role === "coordinator" ? "" : " AND published=1"} ORDER BY updated_at DESC,id`).bind(c.workspaceId).all<ArticleRow>();
    return json({ articles: rows.results.map(article => ({ ...article, published: Boolean(article.published) })) });
  }
  coordinator(c);
  const data = await input(request);
  const title = textField(data.title, "The title", 5, 160);
  const body = textField(data.body, "The article", 20, 16000);
  if (typeof data.category !== "string" || !Object.prototype.hasOwnProperty.call(CATEGORY_INFO, data.category)) fail(400, "Choose a valid article category.");
  if (typeof data.published !== "boolean") fail(400, "Choose whether the article is published.");
  const now = new Date().toISOString();
  const article = { id: data.id === undefined ? crypto.randomUUID() : textField(data.id, "The article ID", 1, 160), title, category: data.category, body, published: data.published, updatedAt: now };
  if (data.id !== undefined) {
    const result = await c.db.prepare("UPDATE knowledge_articles SET title=?,category=?,body=?,published=?,author_id=?,updated_at=? WHERE id=? AND workspace_id=?").bind(title, data.category, body, Number(data.published), c.actor.id, now, article.id, c.workspaceId).run();
    if (!result.meta.changes) fail(404, "Article not found in this workspace.");
  } else {
    await c.db.prepare("INSERT INTO knowledge_articles(id,workspace_id,title,category,body,published,author_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(article.id, c.workspaceId, title, data.category, body, Number(data.published), c.actor.id, now, now).run();
  }
  return json({ article }, data.id === undefined ? 201 : 200);
}

function mean(values: number[]) { return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 100) / 100 : null; }
/** Quoting alone does not stop spreadsheet formulas; prefix dangerous cells too. */
function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
async function reports(c: FeatureContext, csv: boolean) {
  staff(c);
  const tickets = await visibleTickets(c);
  if (csv) {
    const fields: Array<keyof Ticket> = ["reference", "title", "category", "department", "status", "priority", "assignedTeam", "assigneeId", "createdAt", "updatedAt", "dueAt"];
    const body = [fields.map(csvCell).join(","), ...tickets.map(ticket => fields.map(field => csvCell(ticket[field])).join(","))].join("\r\n") + "\r\n";
    return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="supportdesk-requests.csv"', "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  }
  const now = new Date().toISOString();
  const resolved = tickets.filter(ticket => ticket.status === "resolved");
  const ids = new Set(tickets.map(ticket => ticket.id));
  const ratings = await c.db.prepare("SELECT r.ticket_id AS ticketId,r.score FROM ticket_ratings r JOIN tickets t ON t.id=r.ticket_id WHERE t.workspace_id=? AND t.status='resolved'").bind(c.workspaceId).all<{ ticketId: string; score: number }>();
  const resolutionHours = resolved.map(ticket => (Date.parse(ticket.updatedAt) - Date.parse(ticket.createdAt)) / 3600000).filter(value => Number.isFinite(value) && value >= 0);
  const count = <T extends string>(values: T[]) => [...new Set(values)].map(value => ({ value, count: values.filter(item => item === value).length }));
  return json({
    summary: { total: tickets.length, active: tickets.length - resolved.length, resolved: resolved.length, overdue: tickets.filter(ticket => ticket.status !== "resolved" && ticket.dueAt <= now).length, avgResolutionHours: mean(resolutionHours), avgRating: mean(ratings.results.filter(row => ids.has(row.ticketId)).map(row => row.score)) },
    byCategory: count(tickets.map(ticket => ticket.category)).map(row => ({ category: row.value, count: row.count })),
    byTeam: count(tickets.map(ticket => ticket.assignedTeam)).map(row => ({ team: row.value, count: row.count })),
  });
}

function eligible(actor: Actor, ticket: Ticket, team: Team): boolean {
  return actor.role !== "student" && actor.team === team && (actor.department === "ALL" || actor.department === ticket.department)
    && (ticket.category !== "teaching" || actor.role === "staff" && actor.team === "HOD");
}
async function manage(request: Request, c: FeatureContext, ticket: StoredTicket) {
  if (!canManageTicket(c.actor, ticket)) fail(403, "Only authorised staff can manage this request.");
  if (ticket.status === "resolved") fail(409, "Reopen this request before changing its assignment or priority.");
  const data = await input(request);
  if (!Number.isSafeInteger(data.revision) || typeof data.revision !== "number" || data.revision < 0) fail(400, "Provide the current request revision.");
  if (data.revision !== ticket.revision) fail(409, "This request changed. Refresh and review its latest details.");
  if (data.assignedTeam === undefined && data.assigneeId === undefined && data.priority === undefined) fail(400, "Choose an assignment or priority change.");
  const team = data.assignedTeam === undefined ? ticket.assignedTeam : data.assignedTeam;
  if (typeof team !== "string" || !TEAMS.includes(team as Team)) fail(400, "Choose a valid responsible team.");
  if (team !== ticket.assignedTeam && c.actor.role !== "coordinator") fail(403, "Only the coordinator can change the responsible team.");
  if (ticket.category === "teaching" && team !== "HOD") fail(400, "Teaching concerns must remain restricted to the HOD.");
  const priority = data.priority === undefined ? ticket.priority : data.priority;
  if (priority !== "normal" && priority !== "urgent") fail(400, "Choose normal or urgent priority.");
  const candidates = c.actors.filter(actor => eligible(actor, ticket, team as Team));
  let assigneeId = ticket.assigneeId;
  if (data.assigneeId !== undefined) {
    if (data.assigneeId !== null && (typeof data.assigneeId !== "string" || !candidates.some(actor => actor.id === data.assigneeId))) fail(400, "Choose a staff member from the responsible team and department.");
    assigneeId = data.assigneeId as string | null;
  } else if (team !== ticket.assignedTeam || assigneeId && !candidates.some(actor => actor.id === assigneeId)) {
    assigneeId = candidates[0]?.id ?? null;
  }
  if (team === ticket.assignedTeam && priority === ticket.priority && assigneeId === ticket.assigneeId) return json({ ok: true });
  const dueAt = priority === ticket.priority ? ticket.dueAt : nextDueAt(priority as Priority, ticket.createdAt);
  // Returning to a previously escalated deadline keeps its flag. The deadline
  // monitor still records only one event for a particular ticket/deadline pair.
  const priorEscalation = priority === ticket.priority ? null : await c.db.prepare("SELECT id FROM escalation_log WHERE ticket_id=? AND due_at=?").bind(ticket.id, dueAt).first();
  const escalated = priority === ticket.priority ? ticket.escalated : priorEscalation ? 1 : 0;
  const now = new Date().toISOString();
  const operation = crypto.randomUUID();
  const changes: string[] = [];
  if (team !== ticket.assignedTeam) changes.push(`team changed to ${team}`);
  if (assigneeId !== ticket.assigneeId) changes.push(`assigned to ${candidates.find(actor => actor.id === assigneeId)?.name ?? "team queue"}`);
  if (priority !== ticket.priority) changes.push(`priority changed to ${priority}; deadline recalculated from submission time`);
  const result = await c.db.batch([
    c.db.prepare("UPDATE tickets SET assigned_team=?,assignee_id=?,priority=?,due_at=?,escalated=?,updated_at=?,revision=revision+1,last_operation=? WHERE id=? AND workspace_id=? AND revision=? AND status!='resolved'").bind(team, assigneeId, priority, dueAt, escalated, now, operation, ticket.id, c.workspaceId, data.revision),
    c.db.prepare("INSERT INTO events(id,ticket_id,label,actor_name,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM tickets WHERE id=? AND workspace_id=? AND last_operation=?)").bind(crypto.randomUUID(), ticket.id, changes.join("; "), c.actor.name, now, ticket.id, c.workspaceId, operation),
  ]);
  if (!result[0].meta.changes) fail(409, "This request changed while you were working. Refresh and try again.");
  return json({ ok: true });
}

/**
 * Called by the application's scheduler/request hook, not by a browser timer.
 * One event is produced for each overdue deadline, without changing access or team.
 */
export async function runEscalations(db: D1Database, workspaceId: string, now = new Date().toISOString()): Promise<number> {
  if (!Number.isFinite(Date.parse(now))) throw new Error("Provide a valid escalation timestamp.");
  const at = new Date(now).toISOString();
  const rows = await db.prepare(`SELECT ${ticketFields} FROM tickets WHERE workspace_id=? AND status!='resolved' AND due_at<=?`).bind(workspaceId, at).all<StoredTicket>();
  let escalatedCount = 0;
  for (const ticket of rows.results) {
    const id = crypto.randomUUID();
    const result = await db.batch([
      db.prepare("INSERT OR IGNORE INTO escalation_log(id,ticket_id,due_at,created_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM tickets WHERE id=? AND workspace_id=? AND revision=? AND status!='resolved' AND due_at=? AND due_at<=?)").bind(id, ticket.id, ticket.dueAt, at, ticket.id, workspaceId, ticket.revision, ticket.dueAt, at),
      db.prepare("UPDATE tickets SET escalated=1,revision=revision+1,last_operation=? WHERE id=? AND workspace_id=? AND revision=? AND status!='resolved' AND due_at=? AND EXISTS(SELECT 1 FROM escalation_log WHERE id=?)").bind(id, ticket.id, workspaceId, ticket.revision, ticket.dueAt, id),
      db.prepare("INSERT INTO events(id,ticket_id,label,actor_name,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM tickets WHERE id=? AND workspace_id=? AND last_operation=?)").bind(`escalation-${id}`, ticket.id, "Resolution target passed: supervisor attention requested within the responsible team. No automatic reassignment was made.", "SupportDesk deadline monitor", at, ticket.id, workspaceId, id),
    ]);
    escalatedCount += result[1].meta.changes ? 1 : 0;
  }
  return escalatedCount;
}

/** Returns null only when another API module should handle the route. */
export async function handleFeatures(request: Request, c: FeatureContext): Promise<Response | null> {
  try {
    const url = new URL(request.url);
    let parts: string[];
    try { parts = url.pathname.replace(/^\/api\//, "").replace(/\/$/, "").split("/").map(decodeURIComponent); }
    catch { fail(400, "The request path is invalid."); }
    const listRoute = parts.length === 1 && ["notifications", "articles", "reports", "reports.csv"].includes(parts[0]);
    const ticketRoute = parts.length === 3 && parts[0] === "tickets" && ["notes", "rating", "manage"].includes(parts[2]);
    if (!listRoute && !ticketRoute) return null;
    if (request.method !== "GET" && request.method !== "POST") fail(405, "Method not supported.");
    if (request.method === "POST") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin || request.headers.get("sec-fetch-site") === "cross-site") fail(403, "Submit changes from the support workspace.");
    }
    if (listRoute) {
      if (parts[0] === "notifications") return await notifications(request, c);
      if (parts[0] === "articles") return await articles(request, c);
      if (request.method !== "GET") fail(405, "Reports are read-only.");
      return await reports(c, parts[0] === "reports.csv");
    }
    const ticket = await loadTicket(c, parts[1]);
    if (parts[2] === "notes") return await notes(request, c, ticket);
    if (parts[2] === "rating") return await rating(request, c, ticket);
    if (request.method !== "POST") fail(405, "Use POST to manage a request.");
    return await manage(request, c, ticket);
  } catch (error) {
    if (error instanceof FeatureError) return json({ error: error.message }, error.status);
    throw error;
  }
}
