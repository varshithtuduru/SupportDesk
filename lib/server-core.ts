import { ACTORS, CATEGORY_INFO, DEFAULT_ROUTING, TEAMS, STATUS_LABELS, canAccessTicket, canManageTicket, routeTicket, nextDueAt, validateTicketInput, makeSampleTickets, type Actor, type Ticket, type Category, type Status } from "./domain.ts";
import { GUIDES, responseTemplate } from "./guides.ts";

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const json = (data: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra } });
const ticketSelect = `SELECT id, reference, title, description, category, department, subject, priority, status, assigned_team AS assignedTeam, assignee_id AS assigneeId, created_by_id AS createdById, created_at AS createdAt, updated_at AS updatedAt, due_at AS dueAt, revision FROM tickets`;
type StoredTicket = Ticket & { revision: number };
export type AccessContext = { workspaceId: string; actor: Actor; actors: Actor[]; viewerName: string; mode: "accounts" | "demo" };
export type Context = AccessContext & { db: D1Database; routing: Record<Category, string> };

export type HandlerDependencies = {
  env: { DB?: D1Database; BUCKET?: R2Bucket };
  getChatGPTUser?: () => Promise<{ userId: string; displayName: string } | null>;
  getAccess?: (request: Request) => Promise<AccessContext | null>;
  features?: (request: Request, context: Context) => Promise<Response | null>;
  aiConfig?: { enabled: boolean; provider: string; model: string | null };
  aiDraft?: (ticket: Ticket, context: Context) => Promise<unknown>;
};

/** The same HTTP handler runs in the Worker and the isolated integration tests. */
export function createHandler({ env, getChatGPTUser, getAccess, features, aiConfig, aiDraft }: HandlerDependencies) {
const queryTickets = ticketSelect.replace(" FROM tickets", `${features ? ", escalated" : ""} FROM tickets`);

function insertTicket(db: D1Database, workspaceId: string, t: Ticket) {
  return db.prepare(`INSERT OR IGNORE INTO tickets (id,workspace_id,reference,title,description,category,department,subject,priority,status,assigned_team,assignee_id,created_by_id,created_at,updated_at,due_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(t.id, workspaceId, t.reference, t.title, t.description, t.category, t.department, t.subject, t.priority, t.status, t.assignedTeam, t.assigneeId, t.createdById, t.createdAt, t.updatedAt, t.dueAt);
}

async function context(request: Request): Promise<Context> {
  if (getAccess) {
    const access = await getAccess(request);
    if (!access) throw new HttpError(401, "Your session has ended. Please sign in again.");
    if (!env.DB) throw new HttpError(503, "The database is not connected yet.");
    const db = env.DB;
    await db.prepare("INSERT OR IGNORE INTO workspaces (id,routing_json,next_ref,created_at) VALUES (?,?,?,?)").bind(access.workspaceId,JSON.stringify(DEFAULT_ROUTING),1000,new Date().toISOString()).run();
    const workspace = await db.prepare("SELECT routing_json FROM workspaces WHERE id=?").bind(access.workspaceId).first<{routing_json:string}>();
    return {...access, db, routing:JSON.parse(workspace!.routing_json)};
  }
  const user = await getChatGPTUser?.();
  if (!user) throw new HttpError(401, "Please sign in to open your private demo workspace.");
  if (!env.DB) throw new HttpError(503, "The database is not connected yet.");
  const db = env.DB;
  const workspaceId = user.userId;
  let workspace = await db.prepare("SELECT routing_json FROM workspaces WHERE id = ?").bind(workspaceId).first<{ routing_json: string }>();
  if (!workspace) {
    const now = new Date().toISOString();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(workspaceId)));
    const prefix = [...digest].map(b => b.toString(16).padStart(2,"0")).join("").slice(0,24);
    const statements = [db.prepare("INSERT OR IGNORE INTO workspaces (id,routing_json,next_ref,created_at) VALUES (?,?,?,?)").bind(workspaceId, JSON.stringify(DEFAULT_ROUTING), 1050, now)];
    for (const sample of makeSampleTickets(now)) {
      const ticket = { ...sample, id: `${prefix}-${sample.id}` };
      statements.push(insertTicket(db, workspaceId, ticket));
      statements.push(db.prepare("INSERT OR IGNORE INTO events (id,ticket_id,label,actor_name,created_at) VALUES (?,?,?,?,?)").bind(`${ticket.id}-created`, ticket.id, `Sample request routed to ${ticket.assignedTeam}`, "Demo setup", ticket.createdAt));
      if (ticket.status === "awaiting_student" || ticket.status === "resolved") {
        const staff = ACTORS.find(a => a.id === ticket.assigneeId)!;
        const body = ticket.status === "resolved" ? "Sample outcome: the lab workstation was checked and the software issue was resolved. Please reopen this request if the issue returns." : "Please share the class date and session number so I can check the attendance register. This is a sample staff reply.";
        statements.push(db.prepare("INSERT OR IGNORE INTO messages (id,ticket_id,author_id,author_name,author_role,body,created_at) VALUES (?,?,?,?,?,?,?)").bind(`${ticket.id}-reply`,ticket.id,staff.id,staff.name,staff.role,body,ticket.updatedAt));
      }
    }
    await db.batch(statements);
    workspace = await db.prepare("SELECT routing_json FROM workspaces WHERE id = ?").bind(workspaceId).first<{ routing_json: string }>();
  }
  const selected = request.headers.get("cookie")?.match(/(?:^|;\s*)sd-persona=([^;]+)/)?.[1];
  // This selects a fictional persona in this signed-in visitor's isolated demo.
  // It is deliberately NOT an enrolment or production staff-role mechanism.
  const actor = ACTORS.find(a => a.id === selected) ?? ACTORS[0];
  return { db, workspaceId, actor, actors:ACTORS, mode:"demo", viewerName: user.displayName, routing: JSON.parse(workspace!.routing_json) };
}

async function loadTicket(c: Context, id: string): Promise<StoredTicket> {
  const ticket = await c.db.prepare(`${queryTickets} WHERE id = ? AND workspace_id = ?`).bind(id,c.workspaceId).first<StoredTicket>();
  if (!ticket || !canAccessTicket(c.actor,ticket)) throw new HttpError(404,"Request not found or unavailable to this profile.");
  return ticket;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 18000) throw new HttpError(413,"The request is too large.");
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new HttpError(400,"Please send valid request details."); }
}

function replyBody(value: unknown) {
  if (typeof value !== "string" || value.trim().length < 5 || value.trim().length > 4000) throw new HttpError(400,"Write a response between 5 and 4,000 characters.");
  return value.trim();
}

async function updateTicket(c: Context, ticket: StoredTicket, values: { status: Status; assigneeId: string | null; dueAt: string }, label: string, body?: string) {
  const now = new Date().toISOString();
  const operation = crypto.randomUUID();
  const resetEscalation = features && label === "Request reopened with a reason" ? ",escalated=0" : "";
  const statements = [c.db.prepare(`UPDATE tickets SET status=?,assignee_id=?,due_at=?,updated_at=?,revision=revision+1,last_operation=?${resetEscalation} WHERE id=? AND workspace_id=? AND revision=?`).bind(values.status,values.assigneeId,values.dueAt,now,operation,ticket.id,c.workspaceId,ticket.revision)];
  statements.push(c.db.prepare("INSERT INTO events (id,ticket_id,label,actor_name,created_at) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM tickets WHERE id=? AND last_operation=?)").bind(crypto.randomUUID(),ticket.id,label,c.actor.name,now,ticket.id,operation));
  if (body) statements.push(c.db.prepare("INSERT INTO messages (id,ticket_id,author_id,author_name,author_role,body,created_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM tickets WHERE id=? AND last_operation=?)").bind(crypto.randomUUID(),ticket.id,c.actor.id,c.actor.name,c.actor.role,body,now,ticket.id,operation));
  const result = await c.db.batch(statements);
  if (!result[0].meta.changes) throw new HttpError(409,"This request changed while you were working. Refresh and try again.");
}

async function ticketAction(c: Context, ticket: StoredTicket, input: Record<string, unknown>) {
  const manager = canManageTicket(c.actor,ticket);
  const values = { status: ticket.status, assigneeId: ticket.assigneeId, dueAt: ticket.dueAt };
  if (["claim", "status", "reply", "reopen"].includes(String(input.action))) {
    if (typeof input.revision !== "number" || !Number.isSafeInteger(input.revision) || input.revision < 0) {
      throw new HttpError(400,"Refresh the request before making a change.");
    }
    if (input.revision !== ticket.revision) {
      throw new HttpError(409,"This request changed since you opened it. Refresh and review the latest updates before sending.");
    }
  }
  if (input.action === "draft") {
    if (!manager) throw new HttpError(403,"Only authorised staff can prepare response drafts.");
    return json({ draft: responseTemplate(ticket.category,ticket.title), sourceLabel: "Sample response template" });
  }
  if (input.action === "ai-draft") {
    if (!manager) throw new HttpError(403,"Only authorised staff can generate reply drafts.");
    if (ticket.status === "resolved") throw new HttpError(409,"Reopen this request before preparing a response.");
    if (!aiDraft || !aiConfig?.enabled) throw new HttpError(503,"AI is not configured. You can use a template or write a reply.");
    try { return json(await aiDraft(ticket,c)); }
    catch (error) { const failure = error as {status?:number;message?:string}; throw new HttpError(failure.status && failure.status>=400 && failure.status<600 ? failure.status : 502, failure.message || "The AI service is unavailable. Your request has not changed."); }
  }
  if (input.action === "claim") {
    if (!manager) throw new HttpError(403,"Only authorised staff can claim requests.");
    if (c.actor.team !== ticket.assignedTeam || (c.actor.department !== "ALL" && c.actor.department !== ticket.department)) throw new HttpError(403,"Only a member of the responsible team and department can claim this request.");
    if (ticket.status === "resolved") throw new HttpError(409,"Reopen the request before claiming it.");
    values.assigneeId = c.actor.id;
    if (ticket.status === "open") values.status = "in_progress";
    await updateTicket(c,ticket,values,`Assigned to ${c.actor.name}`);
  } else if (input.action === "status") {
    if (!manager) throw new HttpError(403,"Only authorised staff can change request status.");
    if (input.status !== "open" && input.status !== "in_progress" && input.status !== "awaiting_student") throw new HttpError(400,"To resolve a request, send a reviewed response explaining the outcome.");
    if (ticket.status === "resolved") throw new HttpError(409,"Use Reopen with a reason for a resolved request.");
    values.status = input.status;
    await updateTicket(c,ticket,values,`Status changed to ${STATUS_LABELS[values.status]}`);
  } else if (input.action === "reply") {
    if (ticket.status === "resolved") throw new HttpError(409,"Reopen this request before adding another reply.");
    const body = replyBody(input.body);
    if (!manager && input.status !== undefined) throw new HttpError(403,"Students cannot approve a resolution or change staff status.");
    if (manager) {
      if (input.status !== undefined && !["in_progress","awaiting_student","resolved"].includes(String(input.status))) throw new HttpError(400,"Choose a valid response status.");
      values.status = (input.status as Status | undefined) ?? (ticket.status === "open" ? "in_progress" : ticket.status);
    } else if (ticket.status === "awaiting_student") values.status = "in_progress";
    await updateTicket(c,ticket,values,manager ? `Staff-approved response sent${values.status === "resolved" ? "; request resolved" : ""}` : "Student added information",body);
  } else if (input.action === "reopen") {
    if (ticket.status !== "resolved") throw new HttpError(409,"Only resolved requests can be reopened.");
    const body = replyBody(input.body);
    values.status = "open";
    values.dueAt = nextDueAt(ticket.priority,new Date().toISOString());
    await updateTicket(c,ticket,values,"Request reopened with a reason",body);
  } else throw new HttpError(400,"Choose a supported request action.");
  return json({ ok: true });
}

async function addAttachment(request: Request, c: Context, ticket: StoredTicket) {
  if (ticket.status === "resolved") throw new HttpError(409,"Reopen the request before adding evidence.");
  if (!env.BUCKET) throw new HttpError(503,"File storage is not connected yet.");
  if (Number(request.headers.get("content-length") ?? 0) > 4*1024*1024) throw new HttpError(413,"Choose a file smaller than 3 MB.");
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0 || file.size > 3*1024*1024) throw new HttpError(400,"Choose a non-empty PDF, PNG or JPG up to 3 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = bytes[0]===0x25 && bytes[1]===0x50 && bytes[2]===0x44 && bytes[3]===0x46 && bytes[4]===0x2d ? "application/pdf" : bytes[0]===0x89 && bytes[1]===0x50 && bytes[2]===0x4e && bytes[3]===0x47 && bytes[4]===0x0d && bytes[5]===0x0a && bytes[6]===0x1a && bytes[7]===0x0a ? "image/png" : bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff ? "image/jpeg" : null;
  if (!detected || detected !== file.type) throw new HttpError(400,"The file contents must match a PDF, PNG or JPG file type.");
  const id = crypto.randomUUID();
  const key = `evidence/${ticket.id}/${id}`;
  const now = new Date().toISOString();
  const name = file.name.replace(/[\x00-\x1f\x7f/\\]/g,"_").slice(0,160) || "attachment";
  await env.BUCKET.put(key,bytes,{ httpMetadata: { contentType: detected } });
  try {
    const result = await c.db.batch([
      c.db.prepare("INSERT INTO attachments (id,ticket_id,name,size,type,object_key,created_at) SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM attachments WHERE ticket_id=?) < 3 AND EXISTS (SELECT 1 FROM tickets WHERE id=? AND workspace_id=? AND revision=? AND status!='resolved')").bind(id,ticket.id,name,file.size,detected,key,now,ticket.id,ticket.id,c.workspaceId,ticket.revision),
      c.db.prepare("INSERT INTO events (id,ticket_id,label,actor_name,created_at) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM attachments WHERE id=? AND ticket_id=?)").bind(crypto.randomUUID(),ticket.id,`Evidence attached: ${name}`,c.actor.name,now,id,ticket.id),
    ]);
    if (!result[0].meta.changes) {
      const count = await c.db.prepare("SELECT COUNT(*) AS count FROM attachments WHERE ticket_id=?").bind(ticket.id).first<{count:number}>();
      if ((count?.count ?? 0) >= 3) throw new HttpError(400,"A request can contain up to three attachments.");
      throw new HttpError(409,"This request changed during the upload. Refresh before attaching evidence.");
    }
  } catch (error) { await env.BUCKET.delete(key); throw error; }
  return json({ ok:true,id },201);
}

async function handleApi(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parts = url.pathname.replace(/^\/api\//,"").split("/").map(decodeURIComponent);
    if (request.method !== "GET" && request.method !== "POST") throw new HttpError(405,"Method not supported.");
    if (request.method === "POST") {
      const origin = request.headers.get("origin");
      if ((origin && origin !== url.origin) || request.headers.get("sec-fetch-site") === "cross-site") throw new HttpError(403,"Use the support workspace to submit changes.");
    }
    const c = await context(request);
    const extensionResponse = features ? await features(request,c) : null;
    if (extensionResponse) return extensionResponse;
    if (parts[0] === "persona" && request.method === "POST") {
      if (c.mode !== "demo") throw new HttpError(403,"Sign in to your own account. Profile switching is disabled.");
      const data = await readJson(request);
      const actor = ACTORS.find(a => a.id === data.actorId);
      if (!actor) throw new HttpError(400,"Choose a valid demo profile.");
      return json({ok:true},200,{ "Set-Cookie": `sd-persona=${actor.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${url.protocol === "https:" ? "; Secure" : ""}` });
    }
    if (parts[0] === "workspace" && request.method === "GET") {
      const result = await c.db.prepare(`${queryTickets} WHERE workspace_id=? ORDER BY updated_at DESC LIMIT 500`).bind(c.workspaceId).all<StoredTicket>();
      return json({ actor:c.actor,actors:c.actors,mode:c.mode,viewerName:c.viewerName,tickets:result.results.filter(t=>canAccessTicket(c.actor,t)),routing:c.routing,guides:GUIDES,ai:aiConfig??{enabled:false,provider:"none",model:null} });
    }
    if (parts[0] === "routing" && request.method === "POST") {
      if (c.actor.role !== "coordinator") throw new HttpError(403,"Only the coordinator can configure routing.");
      const { routing } = await readJson(request);
      if (!routing || typeof routing !== "object" || Array.isArray(routing)) throw new HttpError(400,"Provide the department routing rules.");
      const input = routing as Record<string, unknown>;
      const clean: Record<string,string> = {};
      for (const category of Object.keys(CATEGORY_INFO)) {
        if (typeof input[category] !== "string" || !TEAMS.includes(input[category] as typeof TEAMS[number])) throw new HttpError(400,"Choose a valid team for every category.");
        clean[category] = input[category] as string;
      }
      if (clean.teaching !== "HOD") throw new HttpError(400,"Teaching concerns must stay restricted to the HOD.");
      await c.db.prepare("UPDATE workspaces SET routing_json=? WHERE id=?").bind(JSON.stringify(clean),c.workspaceId).run();
      return json({ok:true});
    }
    if (parts[0] === "attachments" && parts[1] && request.method === "GET") {
      const attachment = await c.db.prepare("SELECT a.*,t.workspace_id FROM attachments a JOIN tickets t ON t.id=a.ticket_id WHERE a.id=? AND t.workspace_id=?").bind(parts[1],c.workspaceId).first<{ticket_id:string;object_key:string;name:string;type:string}>();
      if (!attachment) throw new HttpError(404,"Attachment not found.");
      await loadTicket(c,attachment.ticket_id);
      const object = await env.BUCKET?.get(attachment.object_key);
      if (!object) throw new HttpError(404,"Attachment not found.");
      return new Response(object.body,{ headers:{"Content-Type":attachment.type,"Content-Disposition":`attachment; filename="evidence"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"} });
    }
    if (parts[0] === "tickets" && !parts[1] && request.method === "POST") {
      if (c.actor.role !== "student") throw new HttpError(403,"Only a student account can submit a request.");
      let data;
      try { data = validateTicketInput(await readJson(request)); } catch(error) { if(error instanceof HttpError) throw error; throw new HttpError(400,(error as Error).message); }
      if (data.department !== c.actor.department) throw new HttpError(400,`This student belongs to ${c.actor.department}. Use that department for the request.`);
      const total = await c.db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE workspace_id=?").bind(c.workspaceId).first<{count:number}>();
      if ((total?.count ?? 0) >= 500) throw new HttpError(400,"This project workspace supports up to 500 requests.");
      const sequence = await c.db.prepare("UPDATE workspaces SET next_ref=next_ref+1 WHERE id=? RETURNING next_ref").bind(c.workspaceId).first<{next_ref:number}>();
      const now = new Date().toISOString();
      const ticket: Ticket = {...data,...routeTicket(data.category,data.department,c.routing,c.actors),id:crypto.randomUUID(),reference:`SD-${sequence!.next_ref}`,status:"open",createdById:c.actor.id,createdAt:now,updatedAt:now,dueAt:nextDueAt(data.priority,now),revision:0};
      await c.db.batch([insertTicket(c.db,c.workspaceId,ticket),c.db.prepare("INSERT INTO events (id,ticket_id,label,actor_name,created_at) VALUES (?,?,?,?,?)").bind(crypto.randomUUID(),ticket.id,`Request submitted and routed to ${ticket.assignedTeam}`,c.actor.name,now)]);
      return json({ticket},201);
    }
    if (parts[0] === "tickets" && parts[1]) {
      const ticket = await loadTicket(c,parts[1]);
      if (parts[2] === "attachments" && request.method === "POST") return await addAttachment(request,c,ticket);
      if (parts[2]) throw new HttpError(404,"Page not found.");
      if (request.method === "POST") return await ticketAction(c,ticket,await readJson(request));
      const [messages,events,attachments] = await Promise.all([
        c.db.prepare("SELECT id,author_id AS authorId,author_name AS authorName,author_role AS authorRole,body,created_at AS createdAt FROM messages WHERE ticket_id=? ORDER BY created_at,id").bind(ticket.id).all(),
        c.db.prepare("SELECT id,label,actor_name AS actorName,created_at AS createdAt FROM events WHERE ticket_id=? ORDER BY created_at,id").bind(ticket.id).all(),
        c.db.prepare("SELECT id,name,size,type,created_at AS createdAt FROM attachments WHERE ticket_id=? ORDER BY created_at,id").bind(ticket.id).all(),
      ]);
      return json({ticket,messages:messages.results,events:events.results,attachments:attachments.results});
    }
    throw new HttpError(404,"Page not found.");
  } catch(error) {
    if (error instanceof HttpError) return json({error:error.message},error.status);
    console.error("SupportDesk request failed",error instanceof Error ? error.message : "Unknown error");
    return json({error:"We could not complete that request. Please try again."},500);
  }
}

return handleApi;
}
