"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, AlertCircle, BarChart3, Bell, BookOpen, Check, CheckCheck, CheckCircle2, ChevronRight, CircleHelp, ClipboardCheck, Clock3, FileCheck2, FileText, FlaskConical, GraduationCap, Headphones, Inbox, Layers3, LayoutDashboard, LoaderCircle, LockKeyhole, LogOut, Menu, MessageSquare, Paperclip, Plus, RefreshCw, Search, Send, Settings2, ShieldCheck, SlidersHorizontal, Sparkles, Ticket as TicketIcon, UploadCloud, Users, Wallet, X } from "lucide-react";
import { TEAMS, CATEGORY_INFO, STATUS_LABELS, DEFAULT_ROUTING, canManageTicket, type Actor, type Category, type Status, type Ticket } from "../lib/domain";
import AuthGate, { AccountSettings, type AuthSession } from "./auth-gate";
import { InternalNotes, KnowledgeView, NotificationsView, ReportsView, ResolutionRating, TicketAssignment, UsersView } from "./supportdesk-features";

type View = "overview" | "requests" | "guides" | "routing" | "notifications" | "reports" | "users";
type Guide = { id: string; title: string; category: Category; body: string };
type AiCapability = { enabled: boolean; provider: string; model: string };
type Workspace = { actor: Actor; actors: Actor[]; viewerName: string; tickets: Ticket[]; routing: Record<Category, string>; guides: Guide[]; mode?: "accounts" | "demo"; ai?: AiCapability };
type PreparedDraft = { draft: string; sourceLabel: string; sources?: { id: string; title: string }[]; provider?: string };
type Message = { id: string; authorId: string; authorName: string; authorRole: string; body: string; createdAt: string };
type HistoryEvent = { id: string; label: string; actorName: string; createdAt: string };
type Attachment = { id: string; name: string; size: number; type: string; createdAt: string };
type Detail = { ticket: Ticket; messages: Message[]; events: HistoryEvent[]; attachments: Attachment[] };
const categories = Object.keys(CATEGORY_INFO) as Category[];
const statuses: Status[] = ["open", "in_progress", "awaiting_student", "resolved"];
const viewLabels: Record<View, string> = { overview: "Overview", requests: "Requests", guides: "Help guides", routing: "Department routing", notifications: "Notifications", reports: "Reports", users: "Users" };

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), path.includes("tickets/") ? 65000 : 20000);
  let response: Response;
  try { response = await fetch(path, { cache: "no-store", ...options, signal: controller.signal }); }
  catch (error) { if (controller.signal.aborted) throw new Error("The request took too long. Please try again; any text you entered is preserved."); throw error; }
  finally { clearTimeout(timeout); }
  let data: T & { error?: string };
  try { data = await response.json(); } catch { throw new Error("We couldn’t load that response. Please try again."); }
  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event("supportdesk:session-expired"));
    const error = new Error(data.error || "Something went wrong. Please try again.") as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return data;
}
function post<T>(path: string, data: unknown) { return api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }); }
function dateLabel(value: string, withTime = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", withTime ? { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short" });
}
function errorText(error: unknown) { return error instanceof Error ? error.message : "Something went wrong. Please try again."; }
function isOverdue(ticket: Ticket) { return ticket.status !== "resolved" && new Date(ticket.dueAt).getTime() < Date.now(); }
function fileSize(bytes: number) { return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`; }

function CategoryIcon({ category }: { category: Category }) {
  const icons = { fees: Wallet, certificates: FileText, academics: BookOpen, attendance: ClipboardCheck, labs: FlaskConical, teaching: Users };
  const Icon = icons[category] || TicketIcon;
  return <span className={`sd-category-icon ${category}`}><Icon aria-hidden="true" /></span>;
}
function StatusBadge({ status }: { status: Status }) {
  const Icon = status === "resolved" ? CheckCheck : status === "in_progress" ? Clock3 : status === "awaiting_student" ? MessageSquare : Inbox;
  return <span className={`sd-badge ${status}`}><Icon aria-hidden="true" />{STATUS_LABELS[status]}</span>;
}
function ErrorNotice({ message, className = "" }: { message: string; className?: string }) {
  return <div className={`sd-error ${className}`} role="alert"><AlertCircle aria-hidden="true" /><span>{message}</span></div>;
}
function Modal({ children, title, subtitle, onClose, wide = false, busy = false }: { children: ReactNode; title: string; subtitle?: string; onClose: () => void; wide?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = `dialog-${title.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
  useEffect(() => {
    const dialog = ref.current;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog?.showModal();
    return () => { document.body.style.overflow = originalOverflow; if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} className={`sd-dialog ${wide ? "sd-dialog-detail" : ""}`} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} onClick={(event) => { if (event.target === event.currentTarget && !busy) { const bounds = event.currentTarget.getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose(); } }}>
    <div className="sd-dialog-heading"><div><h2 id={titleId}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="sd-icon-button" aria-label="Close dialog" onClick={onClose} disabled={busy}><X size={18} /></button></div>{children}
  </dialog>;
}
function validateFiles(files: File[], existing = 0) {
  if (files.length + existing > 3) throw new Error("You can attach up to 3 files to a request.");
  for (const file of files) {
    if (!["application/pdf", "image/png", "image/jpeg"].includes(file.type)) throw new Error("Please choose a PDF, PNG, or JPG file.");
    if (file.size > 3 * 1024 * 1024) throw new Error(`${file.name} is too large. Each file must be 3 MB or smaller.`);
    if (file.size === 0) throw new Error(`${file.name} is empty. Please choose a different file.`);
  }
}
async function uploadFiles(ticketId: string, files: File[]) {
  for (const file of files) { const data = new FormData(); data.append("file", file); await api(`/api/tickets/${ticketId}/attachments`, { method: "POST", body: data }); }
}

function NewRequest({ actor, routing, demo, onClose, onCreated }: { actor: Actor; routing: Record<Category, string>; demo: boolean; onClose: () => void; onCreated: (ticket: Ticket, warning?: string) => void }) {
  const [category, setCategory] = useState<Category>("fees");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError("");
    const form = new FormData(event.currentTarget);
    try {
      validateFiles(files); setBusy(true);
      const { ticket } = await post<{ ticket: Ticket }>("/api/tickets", { title: form.get("title"), description: form.get("description"), category, department: actor.department, subject: form.get("subject") || "", priority: form.get("priority") });
      let warning = "";
      try { await uploadFiles(ticket.id, files); } catch (uploadError) { warning = `Request created, but an attachment could not be uploaded. ${errorText(uploadError)}`; }
      onCreated(ticket, warning);
    } catch (requestError) { setError(errorText(requestError)); setBusy(false); }
  }
  return <Modal title="How can we help?" subtitle="Tell us what happened. We’ll get your request to the right team." onClose={onClose} busy={busy}>
    <form onSubmit={submit}>
      <div className="sd-dialog-body sd-form">
        {error && <ErrorNotice message={error} />}
        <div className="sd-form-row">
          <div className="sd-field"><label htmlFor="request-category">Request category</label><select id="request-category" name="category" className="sd-select" value={category} onChange={e => setCategory(e.target.value as Category)} disabled={busy}>{categories.map(key => <option key={key} value={key}>{CATEGORY_INFO[key].label}</option>)}</select></div>
          <div className="sd-field"><label htmlFor="request-department">Your department</label><input id="request-department" name="department" value={actor.department} readOnly /><small>From your student profile</small></div>
        </div>
        <div className="sd-category-preview"><Users aria-hidden="true" /><span>Routed to <strong>{routing[category] || CATEGORY_INFO[category].team}</strong>. {category === "teaching" ? "Teaching concerns are restricted to the designated HOD." : "The responsible staff member will review and respond."}</span></div>
        <div className="sd-field"><label htmlFor="request-title">Give your request a title</label><input id="request-title" name="title" placeholder={category === "fees" ? "Fee paid, but payment status is still pending" : "Briefly describe what you need help with"} required minLength={6} maxLength={140} disabled={busy} autoComplete="off" /></div>
        {(category === "academics" || category === "attendance" || category === "labs" || category === "teaching") && <div className="sd-field"><label htmlFor="request-subject">Subject or lab <span>optional</span></label><input id="request-subject" name="subject" placeholder="For example, Database Management Systems" maxLength={120} disabled={busy} /></div>}
        <div className="sd-field"><label htmlFor="request-description">What happened?</label><textarea id="request-description" name="description" placeholder={category === "fees" ? `Include the payment date, amount, and transaction reference.${demo ? " Please use sample information in this demo." : ""}` : `Include the relevant dates and details so the team can help.${demo ? " Use sample information in this demo." : ""}`} minLength={20} maxLength={4000} required disabled={busy} /><small>At least 20 characters. Include the details needed to investigate your request.</small></div>
        <div className="sd-field"><label htmlFor="request-priority">Priority</label><select id="request-priority" name="priority" className="sd-select" defaultValue="normal" disabled={busy}><option value="normal">Normal - standard response window</option><option value="urgent">Urgent - a deadline needs attention</option></select><small>Resolution targets: 72 elapsed hours for normal requests, 24 hours for urgent requests.</small></div>
        <div className="sd-field"><label htmlFor="request-files">Supporting documents <span>optional</span></label><div className="sd-upload"><UploadCloud aria-hidden="true" /><label htmlFor="request-files">Add a receipt or a screenshot</label><small>PDF, PNG or JPG · up to 3 files · 3 MB each</small><input id="request-files" type="file" multiple accept="application/pdf,image/png,image/jpeg" disabled={busy} onChange={event => { const chosen = Array.from(event.target.files || []); try { validateFiles(chosen); setFiles(chosen); setError(""); } catch (fileError) { setError(errorText(fileError)); event.target.value = ""; setFiles([]); } }} /></div>{files.length > 0 && <div className="sd-file-list">{files.map((file,index) => <span className="sd-file-pill" key={`${file.name}-${index}`}><Paperclip />{file.name}</span>)}</div>}</div>
      </div>
      <div className="sd-dialog-footer"><button className="sd-button" type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="sd-button sd-button-primary" type="submit" disabled={busy}>{busy ? <LoaderCircle className="sd-spinner" /> : <Send />}{busy ? "Submitting…" : "Submit request"}</button></div>
    </form>
  </Modal>;
}

function TicketDetail({ id, actor, actors, extended, ai, onClose, onChanged }: { id: string; actor: Actor; actors: Actor[]; extended: boolean; ai?: AiCapability; onClose: () => void; onChanged: (message?: string) => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [replyStatus, setReplyStatus] = useState<Status>("in_progress");
  const [status, setStatus] = useState<Status>("open");
  const [draftCandidate, setDraftCandidate] = useState<PreparedDraft | null>(null);
  const [draftUsed, setDraftUsed] = useState<PreparedDraft | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const refresh = useCallback(async () => { const next = await api<Detail>(`/api/tickets/${id}`); setDetail(next); setStatus(next.ticket.status); return next; }, [id]);
  useEffect(() => { let alive = true; api<Detail>(`/api/tickets/${id}`).then(next => { if (alive) { setDetail(next); setStatus(next.ticket.status); setReplyStatus(next.ticket.status === "resolved" || next.ticket.status === "open" ? "in_progress" : next.ticket.status); } }).catch(err => { if (alive) setError(errorText(err)); }).finally(() => { if (alive) setLoading(false); }); return () => { alive = false; }; }, [id]);
  async function mutate(action: string, body: Record<string, unknown> = {}) {
    setBusy(action); setError("");
    try {
      const result = await post<PreparedDraft>(`/api/tickets/${id}`, { action, revision: detail?.ticket.revision, ...body });
      if (action === "draft" || action === "ai-draft") {
        if (!result.draft) throw new Error("No draft was returned. Your written reply is preserved.");
        setDraftCandidate({ ...result, sourceLabel: result.sourceLabel || (action === "draft" ? "Response template" : "AI-assisted draft") });
      }
      else {
        try { await refresh(); } catch { setError("Your change was saved, but the latest details could not be loaded. Close and reopen this request to see the update."); }
        onChanged(action === "reply" ? (actor.role === "student" ? "Your message was added." : "Your approved reply was sent.") : action === "reopen" ? "Request reopened for review." : action === "claim" ? "Request assigned to you." : "Request status updated.");
      }
      return true;
    } catch (err) {
      if ((err as Error & { status?: number })?.status === 409) {
        await refresh().catch(() => {});
        onChanged();
        setError(`${errorText(err)} The latest request has been loaded. Your typed reply is preserved; review it before trying again.`);
      } else setError(errorText(err));
      return false;
    }
    finally { setBusy(""); }
  }
  async function sendReply(event: FormEvent) { event.preventDefault(); if (await mutate("reply", { body: reply, ...(actor.role !== "student" ? { status: replyStatus } : {}) })) { setReply(""); setDraftUsed(null); setDraftCandidate(null); } }
  async function reopen(event: FormEvent) { event.preventDefault(); if (await mutate("reopen", { body: reopenReason })) { setReopening(false); setReopenReason(""); } }
  async function attachFiles(selected: File[]) {
    setError("");
    try { validateFiles(selected, detail?.attachments.length || 0); setBusy("attachment"); await uploadFiles(id, selected); await refresh(); onChanged("Attachment added to your request."); }
    catch (err) { setError(errorText(err)); await refresh().catch(() => {}); }
    finally { setBusy(""); if (fileRef.current) fileRef.current.value = ""; }
  }
  const ticket = detail?.ticket;
  const manage = !!ticket && canManageTicket(actor, ticket);
  const assignee = ticket ? actors.find(person => person.id === ticket.assigneeId) : null;
  const activeTicket = !!ticket && ticket.status !== "resolved";
  return <Modal title={ticket?.title || "Request details"} subtitle={ticket ? `${ticket.reference} · ${CATEGORY_INFO[ticket.category].label}` : "Loading the latest request information"} onClose={onClose} wide busy={!!busy}>
    {loading ? <div className="sd-empty"><LoaderCircle className="sd-spinner" /><p>Loading request…</p></div> : !detail || !ticket ? <div className="sd-dialog-body"><ErrorNotice message={error || "This request is unavailable."} /></div> : <>
      <div className="sd-detail-top">
        {error && <ErrorNotice message={error} className="sd-page-error" />}
        <div className="sd-detail-title-line"><StatusBadge status={ticket.status} />{ticket.priority === "urgent" && <span className="sd-badge urgent"><AlertCircle />Urgent</span>}{extended && manage && ticket.escalated === 1 && activeTicket && <span className="sd-badge urgent"><Clock3 />Supervisor attention</span>}{ticket.category === "teaching" && <span className="sd-demo-tag"><LockKeyhole />Restricted request</span>}</div>
        <dl className="sd-detail-meta"><div><dt>Responsible team</dt><dd>{ticket.assignedTeam}</dd></div><div><dt>Assigned to</dt><dd>{assignee?.name || "Awaiting assignment"}</dd></div><div><dt>Department</dt><dd>{ticket.department}{ticket.subject ? ` · ${ticket.subject}` : ""}</dd></div><div><dt>{ticket.status === "resolved" ? "Last updated" : "Resolution target"}</dt><dd>{dateLabel(ticket.status === "resolved" ? ticket.updatedAt : ticket.dueAt, true)}{isOverdue(ticket) ? " · Overdue" : ""}</dd></div></dl>
      </div>
      <div className="sd-detail-columns">
        <div>
          <h3 className="sd-detail-section-title">The request</h3><p className="sd-description">{ticket.description}</p>
          {detail.attachments.length > 0 && <div className="sd-attachment-list">{detail.attachments.map(file => <a className="sd-attachment" href={`/api/attachments/${file.id}`} key={file.id} target="_blank" rel="noopener noreferrer"><Paperclip /><span>{file.name}</span><small>{fileSize(file.size)}</small></a>)}</div>}
          {activeTicket && detail.attachments.length < 3 && <div className="sd-attachment-upload-box"><label className="sd-detail-attachment-label" htmlFor="detail-files">Add evidence · PDF, PNG or JPG · 3 MB each</label><input ref={fileRef} id="detail-files" type="file" multiple accept="application/pdf,image/png,image/jpeg" className="sd-inline-upload" disabled={!!busy} onChange={e => { const files = Array.from(e.target.files || []); if (files.length) void attachFiles(files); }} /></div>}
          <h3 className="sd-detail-section-title">Conversation</h3>
          {detail.messages.length ? <div className="sd-messages">{detail.messages.map(message => <article className={`sd-message ${message.authorRole !== "student" ? "staff" : ""}`} key={message.id}><div className="sd-message-head"><strong>{message.authorName}</strong>{message.authorRole !== "student" && <span className="sd-approved"><ShieldCheck />Staff reply</span>}<time dateTime={message.createdAt}>{dateLabel(message.createdAt,true)}</time></div><div className="sd-message-body">{message.body}</div></article>)}</div> : <p className="sd-conversation-empty">No replies yet. Updates from the responsible team will appear here.</p>}
          {ticket.status === "resolved" ? <><div className="sd-closed-note"><CheckCircle2 /><div><strong>This request is marked resolved.</strong><p>{actor.role === "student" ? "Still need help? Reopen the request and explain what remains unresolved." : "The student can reopen this request if the issue persists."}</p></div></div>{actor.role === "student" && (reopening ? <form className="sd-reply" onSubmit={reopen}><div className="sd-field"><label htmlFor="reopen-reason">What still needs attention?</label><textarea id="reopen-reason" required minLength={10} maxLength={2000} value={reopenReason} onChange={e => setReopenReason(e.target.value)} disabled={!!busy} placeholder="Explain why the issue remains unresolved." /></div><div className="sd-reply-actions"><button type="button" className="sd-button" onClick={() => setReopening(false)} disabled={!!busy}>Cancel</button><button className="sd-button sd-button-primary" disabled={!!busy}>{busy === "reopen" ? <LoaderCircle className="sd-spinner" /> : <RefreshCw />}Reopen request</button></div></form> : <button className="sd-button" onClick={() => setReopening(true)}><RefreshCw />Reopen request</button>)}</> : <form className="sd-reply" onSubmit={sendReply}>
            {manage && <><div className="sd-template-bar"><div><strong><FileCheck2 />Reply assistance</strong><small>Staff review required before sending</small></div><div className="sd-actions"><button type="button" className="sd-button sd-button-small" disabled={!!busy} onClick={() => void mutate("draft")}>{busy === "draft" ? <LoaderCircle className="sd-spinner" /> : <FileText />}Prepare reply template</button>{extended && ai?.enabled && ticket.category !== "teaching" && <button type="button" className="sd-button sd-button-small" disabled={!!busy} onClick={() => void mutate("ai-draft")}>{busy === "ai-draft" ? <LoaderCircle className="sd-spinner" /> : <Sparkles />}Generate AI draft</button>}</div></div>{extended && <p className="sd-approval-note">{ticket.category === "teaching" ? "AI drafting is unavailable for restricted teaching concerns. Write a reviewed reply or use a fixed template." : ai?.enabled ? "Generate AI draft sends the request title, description, and published guide excerpts to " + ai.provider + ". Attachments and account profiles are not included. Verify the draft and student records before sending." : "AI drafting is not configured. Reply templates are fixed starting points, not AI-generated answers."}</p>}{draftCandidate && <div className="sd-draft-preview"><div className="sd-inline-heading"><strong>{draftCandidate.sourceLabel}</strong><button type="button" className="sd-icon-button" aria-label="Dismiss prepared draft" onClick={() => setDraftCandidate(null)}><X size={16} /></button></div><p className="sd-message-body">{draftCandidate.draft}</p>{draftCandidate.sources && <div className="sd-ai-sources"><p>Reference articles supplied</p>{draftCandidate.sources.length ? <ul>{draftCandidate.sources.map(source => <li key={source.id}>{source.title}</li>)}</ul> : <span>No guide references were returned. Verify this draft carefully.</span>}</div>}<button type="button" className="sd-button" onClick={() => { setReply(draftCandidate.draft); setDraftUsed(draftCandidate); setDraftCandidate(null); }}>Use this draft{reply.trim() ? " and replace my reply" : ""}</button><small>Nothing is sent until you approve the editable reply below.</small></div>}</>}
            <div className="sd-field"><label htmlFor="ticket-reply">{manage ? "Review your reply" : "Add a message"}</label><textarea id="ticket-reply" name="reply" minLength={5} maxLength={4000} required value={reply} onChange={e => setReply(e.target.value)} disabled={!!busy} placeholder={manage ? "Write a response after checking the relevant records, or start with a reply template." : "Add details or ask for an update…"} /></div>
            {manage && <><p className="sd-approval-note"><ShieldCheck />{draftUsed ? draftUsed.sourceLabel + ". You are responsible for verifying this reply; generated text can be incomplete or incorrect." : "You are responsible for verifying the information in this reply. Drafts are not visible to students."}</p>{draftUsed?.sources && draftUsed.sources.length > 0 && <div className="sd-ai-sources"><p>Reference articles supplied</p><ul>{draftUsed.sources.map(source => <li key={source.id}>{source.title}</li>)}</ul></div>}</>}
            <div className="sd-reply-actions">{manage ? <select className="sd-select sd-filter-select" aria-label="Status after sending reply" value={replyStatus} onChange={e => setReplyStatus(e.target.value as Status)} disabled={!!busy}>{statuses.filter(value => value !== "open").map(value => <option value={value} key={value}>{STATUS_LABELS[value]}</option>)}</select> : <span />}<button className="sd-button sd-button-primary" type="submit" disabled={!!busy || reply.trim().length < 5}>{busy === "reply" ? <LoaderCircle className="sd-spinner" /> : manage ? <ShieldCheck /> : <Send />}{manage ? "Approve & send" : "Send message"}</button></div>
          </form>}
          {extended && manage && <InternalNotes ticketId={id} />}
          {extended && actor.role === "student" && ticket.status === "resolved" && <ResolutionRating ticketId={id} />}
        </div>
        <aside className="sd-detail-side">
          {manage && activeTicket && extended && <TicketAssignment ticket={ticket} actor={actor} actors={actors} onChanged={async () => { await refresh(); onChanged("Assignment updated."); }} />}
          {manage && activeTicket && <div className="sd-manage-box">{ticket.assigneeId !== actor.id && actor.team === ticket.assignedTeam && (actor.department === "ALL" || actor.department === ticket.department) && <button type="button" className="sd-button" disabled={!!busy} onClick={() => void mutate("claim")}><Users />{busy === "claim" ? "Assigning…" : "Assign to me"}</button>}<div className="sd-field"><label htmlFor="manage-status">Update status</label><select id="manage-status" className="sd-select" value={status} onChange={e => setStatus(e.target.value as Status)} disabled={!!busy}>{statuses.filter(value => value !== "resolved").map(value => <option value={value} key={value}>{STATUS_LABELS[value]}</option>)}</select></div><button className="sd-button" disabled={!!busy || status === ticket.status} onClick={() => void mutate("status", { status })}>{busy === "status" ? "Saving…" : "Save status"}</button><p className="sd-approval-note">To resolve this request, send a reviewed reply explaining the outcome.</p></div>}
          <h3 className="sd-detail-section-title">Request activity</h3><div className="sd-timeline">{detail.events.map(event => <div className="sd-timeline-item" key={event.id}><p>{event.label}</p><span>{event.actorName}</span><span>{dateLabel(event.createdAt,true)}</span></div>)}</div>
        </aside>
      </div>
    </>}
  </Modal>;
}

function RoutingView({ routing, onSave }: { routing: Record<Category,string>; onSave: () => void }) {
  const [draft, setDraft] = useState<Record<Category,string>>({ ...routing });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const teams = TEAMS;
  const changed = categories.some(category => draft[category] !== routing[category]);
  useEffect(() => { setDraft({ ...routing }); }, [routing]);
  async function save(event: FormEvent) { event.preventDefault(); setBusy(true); setError(""); try { await post("/api/routing", { routing: draft }); onSave(); } catch (err) { setError(errorText(err)); } finally { setBusy(false); } }
  return <><div className="sd-guide-note"><SlidersHorizontal /><span>Choose the team that receives each type of request. Staff members still review and respond. Teaching concerns always go to the designated HOD.</span></div>{error && <ErrorNotice message={error} className="sd-page-error" />}<form className="sd-panel" onSubmit={save}><div className="sd-routing">{categories.map(category => <div className="sd-routing-row" key={category}><div className="sd-routing-info"><CategoryIcon category={category} /><div><strong>{CATEGORY_INFO[category].label}</strong><p>{CATEGORY_INFO[category].description}</p></div></div><div><label htmlFor={`routing-${category}`} className="sd-screen-reader">Team for {CATEGORY_INFO[category].label}</label><select id={`routing-${category}`} className="sd-select sd-filter-select" value={draft[category]} disabled={busy || category === "teaching"} onChange={e => setDraft({ ...draft, [category]: e.target.value })}>{teams.map(team => <option key={team} value={team}>{team}</option>)}</select></div></div>)}</div><div className="sd-routing-footer"><p>Routing changes apply to new requests. Existing requests keep their current owner and history.</p><button className="sd-button sd-button-primary" disabled={busy || !changed}>{busy ? <LoaderCircle className="sd-spinner" /> : <Check />}{busy ? "Saving…" : "Save routing"}</button></div></form></>;
}

export default function SupportDeskClient() {
  return <AuthGate>{(session, reload) => <WorkspaceClient session={session} onSessionChange={reload} />}</AuthGate>;
}

function WorkspaceClient({ session, onSessionChange }: { session: AuthSession; onSessionChange: () => void }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [view, setView] = useState<View>("overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [newRequest, setNewRequest] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [toast, setToast] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const accounts = session.mode === "accounts";
  const refresh = useCallback(async () => { const data = await api<Workspace>("/api/workspace"); setWorkspace(data); setError(""); return data; }, []);
  useEffect(() => { let alive = true; api<Workspace>("/api/workspace").then(data => { if (alive) setWorkspace(data); }).catch(err => { if (alive) setError(errorText(err)); }).finally(() => { if (alive) setLoading(false); }); return () => { alive = false; }; }, []);
  useEffect(() => { if (!toast) return; const timeout = window.setTimeout(() => setToast(""), 6500); return () => window.clearTimeout(timeout); }, [toast]);
  useEffect(() => { if (!mobileOpen) return; const handle = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileOpen(false); }; window.addEventListener("keydown", handle); return () => window.removeEventListener("keydown", handle); }, [mobileOpen]);
  const tickets = workspace?.tickets || [];
  const visible = useMemo(() => tickets.filter(ticket => (statusFilter === "all" || ticket.status === statusFilter) && (categoryFilter === "all" || ticket.category === categoryFilter) && `${ticket.title} ${ticket.reference} ${ticket.description} ${ticket.assignedTeam}`.toLowerCase().includes(search.toLowerCase())).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)), [tickets, search, statusFilter, categoryFilter]);
  const actor = workspace?.actor;
  const stats = useMemo(() => ({ total: tickets.length, active: tickets.filter(ticket => ticket.status !== "resolved").length, waiting: tickets.filter(ticket => ticket.status === "awaiting_student").length, resolved: tickets.filter(ticket => ticket.status === "resolved").length, overdue: tickets.filter(isOverdue).length }), [tickets]);
  function navigate(next: View) { setView(next); setMobileOpen(false); setSearch(""); setStatusFilter("all"); setCategoryFilter("all"); }
  async function switchPersona(actorId: string) { setSwitching(true); setError(""); setSelectedId(null); setNewRequest(false); try { await post("/api/persona", { actorId }); const next = await refresh(); if (next.actor.role !== "coordinator" && view === "routing") setView("overview"); setSearch(""); setStatusFilter("all"); setCategoryFilter("all"); } catch (err) { setError(errorText(err)); } finally { setSwitching(false); } }
  async function changed(message?: string) { if (message) setToast(message); try { await refresh(); } catch (err) { setError(errorText(err)); } }
  async function retry() { setLoading(true); try { await refresh(); } catch (err) { setError(errorText(err)); } finally { setLoading(false); } }
  async function logout() { setLoggingOut(true); setError(""); try { await post("/api/auth/logout", {}); onSessionChange(); } catch (err) { setError(errorText(err)); setLoggingOut(false); } }
  if (loading || !workspace || !actor) return <div className="sd-loading"><div><span className="sd-brandmark" style={{ margin: "0 auto" }}><Headphones /></span><h1>SupportDesk</h1>{loading ? <><p>Getting your campus workspace ready.</p><LoaderCircle className="sd-spinner" size={23} style={{ margin: "15px auto" }} /></> : <><ErrorNotice message={error || "Couldn’t load your workspace."} /><button className="sd-button sd-button-primary" style={{ marginTop: 20 }} onClick={() => void retry()}><RefreshCw />Try again</button></>}</div></div>;
  const student = actor.role === "student";
  const list = view === "overview" && !search && statusFilter === "all" && categoryFilter === "all" ? visible.slice(0,5) : visible;
  return <div className="sd-app">
    {mobileOpen && <button className="sd-overlay" onClick={() => setMobileOpen(false)} aria-label="Close navigation" />}
    <aside className={`sd-sidebar ${mobileOpen ? "is-open" : ""}`} aria-label="Main navigation">
      <button className="sd-logo" onClick={() => navigate("overview")} aria-label="SupportDesk overview"><span className="sd-brandmark"><Headphones /></span>supportdesk<span style={{ color: "#72a48b", marginLeft: -9 }}>.</span></button>
      <button className="sd-icon-button sd-sidebar-close" onClick={() => setMobileOpen(false)} aria-label="Close navigation"><X /></button>
      <div className="sd-workspace-card"><div className="sd-workspace-icon"><GraduationCap size={19} /></div><div><strong>Campus workspace</strong><span>Student support, connected</span></div></div>
      <div className="sd-nav-label">Workspace</div>
      <nav className="sd-nav">
        <button className={view === "overview" ? "is-active" : ""} onClick={() => navigate("overview")} aria-current={view === "overview" ? "page" : undefined}><LayoutDashboard />Overview</button>
        <button className={view === "requests" ? "is-active" : ""} onClick={() => navigate("requests")} aria-current={view === "requests" ? "page" : undefined}><TicketIcon />{student ? "My requests" : "Team requests"}<span className="sd-nav-count">{stats.active}</span></button>
        <button className={view === "guides" ? "is-active" : ""} onClick={() => navigate("guides")} aria-current={view === "guides" ? "page" : undefined}><BookOpen />Help guides</button>
        {accounts && <button className={view === "notifications" ? "is-active" : ""} onClick={() => navigate("notifications")} aria-current={view === "notifications" ? "page" : undefined}><Bell />Notifications</button>}
        {accounts && !student && <button className={view === "reports" ? "is-active" : ""} onClick={() => navigate("reports")} aria-current={view === "reports" ? "page" : undefined}><BarChart3 />Reports</button>}
        {actor.role === "coordinator" && <button className={view === "routing" ? "is-active" : ""} onClick={() => navigate("routing")} aria-current={view === "routing" ? "page" : undefined}><Settings2 />Department routing</button>}
        {accounts && actor.role === "coordinator" && <button className={view === "users" ? "is-active" : ""} onClick={() => navigate("users")} aria-current={view === "users" ? "page" : undefined}><Users />Users</button>}
      </nav>
      <div className="sd-sidebar-bottom"><div className="sd-review-note"><ShieldCheck /><strong>A person behind every reply.</strong><p>Official responses are reviewed and sent by the responsible staff member.</p></div><div className="sd-version">SUPPORTDESK &nbsp; / &nbsp; {accounts ? "V1.0" : "DEMO"}</div></div>
    </aside>
    <main className="sd-main">
      <header className="sd-topbar"><button className="sd-icon-button sd-mobile-menu" aria-label="Open navigation" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Menu size={18} /></button><div className="sd-breadcrumb"><span>Workspace</span><ChevronRight /><strong>{viewLabels[view]}</strong></div><div className="sd-top-actions">{!accounts && <span className="sd-demo-tag"><LockKeyhole />Private demo · sample records</span>}<div className="sd-profile"><span className="sd-avatar">{actor.initials}</span>{accounts ? <button className="sd-account-button" onClick={() => setAccountOpen(true)} aria-label="Open account and password settings"><strong>{actor.name}</strong><span>{student ? actor.department + " student" : actor.team} · Account</span></button> : <div><label className="sd-profile-label" htmlFor="demo-persona">Demo profile</label><select id="demo-persona" className="sd-select" value={actor.id} disabled={switching} onChange={event => void switchPersona(event.target.value)}>{workspace.actors.map(person => <option value={person.id} key={person.id}>{person.name} · {person.role === "student" ? "Student" : person.team}</option>)}</select></div>}</div>{accounts && <button className="sd-button sd-button-small sd-logout" disabled={loggingOut} onClick={() => void logout()} aria-label="Sign out">{loggingOut ? <LoaderCircle className="sd-spinner" /> : <LogOut />}<span>Sign out</span></button>}</div></header>
      <div className={`sd-content ${switching ? "sd-refreshing" : ""}`} aria-busy={switching}>
        <div className="sd-page-heading"><div><p className="sd-eyebrow">{student ? "Your campus, here to help" : actor.team + " workspace"}</p><h1>{view === "overview" ? "A little help. A lot of clarity." : view === "requests" ? student ? "My requests" : "Team requests" : view === "guides" ? "A good place to start." : view === "routing" ? "The right request. The right team." : view === "notifications" ? "Every update, in one place." : view === "reports" ? "A clearer view of support." : "The people behind your support."}</h1><p>{view === "overview" ? "One place for your requests, updates, and next steps." : view === "requests" ? "Every conversation, with a clear owner and a visible outcome." : view === "guides" ? accounts ? "Campus procedures, ready when you need them." : "Simple sample guides for common campus requests." : view === "routing" ? "Set up how your campus handles incoming requests." : view === "notifications" ? "Keep up with replies and changes to your requests." : view === "reports" ? "Track request volume, resolution, and student feedback." : "Manage accounts, staff invitations, and access."}</p></div>{student && (view === "overview" || view === "requests") && <button className="sd-button sd-button-primary" onClick={() => setNewRequest(true)}><Plus />New request</button>}</div>
        {error && <ErrorNotice message={error} className="sd-page-error" />}
        {view === "overview" && <><section className="sd-welcome"><div><span className="sd-welcome-chip"><ShieldCheck />Human-reviewed support</span><h2>Hello, {actor.name.split(" ")[0]}. {student ? "You’re in the right place." : "Let’s move things forward."}</h2><p>{student ? "Fees, attendance, certificates, or something else. Share your concern and follow it all the way to resolution." : `You have ${stats.active} active ${stats.active === 1 ? "request" : "requests"} in your workspace. Review the details, verify the records, and keep students informed.`}</p></div><div className="sd-welcome-art" aria-hidden="true"><div className="sd-art-tile"><MessageSquare /></div><div className="sd-art-mini"><Check /></div></div></section><section className="sd-stats" aria-label="Request summary"><Stat label="Total requests" value={stats.total} hint="In your current workspace" icon={<Layers3 />} /><Stat label="Active requests" value={stats.active} hint={`${stats.overdue} ${stats.overdue === 1 ? "request" : "requests"} past resolution target`} tone="amber" icon={<Clock3 />} /><Stat label={student ? "Awaiting your reply" : "New requests"} value={student ? stats.waiting : tickets.filter(ticket => ticket.status === "open").length} hint={student ? "A little more detail needed" : "Open requests to review"} tone="violet" icon={<MessageSquare />} /><Stat label="Resolved" value={stats.resolved} hint="An outcome, on the record" tone="green" icon={<CheckCheck />} /></section></>}
        {(view === "overview" || view === "requests") && <div className={view === "overview" ? "sd-dashboard-grid" : ""}><section className="sd-panel"><div className="sd-panel-heading"><div><h2>{view === "overview" ? "Recent requests" : "All requests"}<span className="sd-count-label">{tickets.length}</span></h2><p>{student ? "Stay up to date without the follow-ups." : "Your team’s requests, ready for review."}</p></div>{view === "overview" ? <button className="sd-text-button" onClick={() => navigate("requests")}>View all requests</button> : <button className="sd-icon-button" aria-label="Refresh requests" onClick={() => void changed("Requests refreshed.")}><RefreshCw size={16} /></button>}</div><div className="sd-filters"><div className="sd-search"><Search aria-hidden="true" /><input aria-label="Search requests" placeholder="Search requests…" value={search} onChange={event => setSearch(event.target.value)} /></div><select className="sd-select sd-filter-select" aria-label="Filter by status" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="all">All statuses</option>{statuses.map(status => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}</select><select className="sd-select sd-filter-select" aria-label="Filter by category" value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}><option value="all">All categories</option>{categories.map(category => <option key={category} value={category}>{CATEGORY_INFO[category].label}</option>)}</select></div><div className="sd-table-head" aria-hidden="true"><span>Request</span><span>Status</span><span className="sd-table-date">Last updated</span></div>{list.length ? list.map(ticket => <button className="sd-ticket-row" key={ticket.id} onClick={() => setSelectedId(ticket.id)} aria-label={`Open ${ticket.reference}: ${ticket.title}`}><div className="sd-ticket-main"><CategoryIcon category={ticket.category} /><div className="sd-ticket-copy"><strong>{ticket.title}</strong><div className="sd-ticket-sub"><span>{ticket.reference}</span><span className="sd-separator" /><span>{ticket.assignedTeam}</span>{ticket.priority === "urgent" && <><span className="sd-separator" /><span style={{ color: "#b47c49" }}>Urgent</span></>}</div></div></div><StatusBadge status={ticket.status} /><div className="sd-ticket-date">{dateLabel(ticket.updatedAt)}<span className={isOverdue(ticket) ? "sd-overdue" : ""}>{ticket.status === "resolved" ? "Completed" : isOverdue(ticket) ? "Resolution overdue" : `Due ${dateLabel(ticket.dueAt)}`}</span></div></button>) : <div className="sd-empty"><Inbox /><h3>{tickets.length ? "No matching requests" : "A clear inbox. A fresh start."}</h3><p>{tickets.length ? "Try another search or reset the filters to see your requests." : student ? "Submit your first request and we’ll route it to the right team." : "Requests assigned to your team will appear here."}</p>{tickets.length ? <button className="sd-button sd-button-small" onClick={() => { setSearch(""); setStatusFilter("all"); setCategoryFilter("all"); }}>Clear filters</button> : student && <button className="sd-button sd-button-primary" onClick={() => setNewRequest(true)}><Plus />New request</button>}</div>}<div className="sd-panel-footer"><span>Showing {list.length} of {visible.length} {visible.length === 1 ? "request" : "requests"}</span><span>Only requests you can access</span></div></section>{view === "overview" && <aside className="sd-side-stack"><section className="sd-panel sd-info-panel"><h2 className="sd-info-title"><Activity />What happens next?</h2><div className="sd-steps"><div className="sd-step"><span className="sd-step-icon"><FileText /></span><div><strong>Share your concern</strong><p>A few details help us understand what you need.</p></div></div><div className="sd-step"><span className="sd-step-icon"><Users /></span><div><strong>The right team reviews</strong><p>Your request gets an owner, not another redirect.</p></div></div><div className="sd-step"><span className="sd-step-icon"><CheckCheck /></span><div><strong>Follow the outcome</strong><p>See replies, track progress, and reopen if needed.</p></div></div></div></section><section className="sd-guidance"><CircleHelp /><h3>A small detail goes a long way.</h3><p>Add dates, a reference number, or a screenshot to help the team investigate.</p><button className="sd-text-button" onClick={() => navigate("guides")}>Explore help guides</button></section></aside>}</div>}
        {view === "guides" && !accounts && <><div className="sd-guide-note"><BookOpen /><span>These are sample procedures for the demo. Your college’s approved documents and policies will be added before real use.</span></div><div className="sd-guide-grid">{workspace.guides.map(guide => <article className="sd-guide-card" key={guide.id}><CategoryIcon category={guide.category} /><h2>{guide.title}</h2><p>{guide.body}</p></article>)}</div>{!workspace.guides.length && <div className="sd-panel sd-empty"><BookOpen /><h3>No guides published yet</h3><p>Your approved campus procedures will appear here when they are added.</p></div>}</>}
        {view === "routing" && actor.role === "coordinator" && <RoutingView routing={workspace.routing || DEFAULT_ROUTING} onSave={() => void changed("Routing updated for new requests.")} />}
        {view === "guides" && accounts && <KnowledgeView coordinator={actor.role === "coordinator"} onChanged={() => void changed("Help guide saved.")} />}
        {view === "notifications" && accounts && <NotificationsView onOpen={setSelectedId} />}
        {view === "reports" && accounts && !student && <ReportsView />}
        {view === "users" && accounts && actor.role === "coordinator" && <UsersView actorId={actor.id} />}
        <div className="sd-footer-note"><LockKeyhole /><span>{accounts ? "Your account determines which requests you can access. Official replies are reviewed by staff." : "Private demo · sample records · use the demo profile selector to explore each role."}</span></div>
      </div>
    </main>
    {toast && <div className="sd-toast" role="status"><CheckCircle2 /><span>{toast}</span><button onClick={() => setToast("")} aria-label="Dismiss message"><X /></button></div>}
    {newRequest && <NewRequest actor={actor} demo={!accounts} routing={workspace.routing || DEFAULT_ROUTING} onClose={() => setNewRequest(false)} onCreated={(ticket, warning) => { setNewRequest(false); setSelectedId(ticket.id); void changed(warning || `${ticket.reference} created and routed to ${ticket.assignedTeam}.`); }} />}
    {selectedId && <TicketDetail key={`${actor.id}-${selectedId}`} id={selectedId} actor={actor} actors={workspace.actors} extended={accounts} ai={workspace.ai} onClose={() => setSelectedId(null)} onChanged={message => void changed(message)} />}
    {accountOpen && <AccountSettings onClose={() => setAccountOpen(false)} onChanged={() => setToast("Password updated. Other sessions have been signed out.")} />}
  </div>;
}

function Stat({ label, value, hint, icon, tone = "" }: { label: string; value: number; hint: string; icon: ReactNode; tone?: string }) { return <div className={`sd-stat ${tone}`}><div className="sd-stat-top"><span>{label}</span><span className="sd-stat-icon">{icon}</span></div><strong className="sd-stat-number">{value}</strong><span className="sd-stat-hint">{hint}</span></div>; }
