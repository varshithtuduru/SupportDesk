import { sql } from "drizzle-orm";
import { integer, sqliteTable, text, index, primaryKey, unique, check } from "drizzle-orm/sqlite-core";

// Reference schema for the full ordered SQL migrations. See db/README.md before
// generating migrations: the legacy Drizzle snapshot covers only migration 0000.
export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(), routingJson: text("routing_json").notNull(),
  nextRef: integer("next_ref").notNull().default(1050), createdAt: text("created_at").notNull(),
});
export const tickets = sqliteTable("tickets", {
  id: text("id").primaryKey(), workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  reference: text("reference").notNull(), title: text("title").notNull(), description: text("description").notNull(),
  category: text("category").notNull(), department: text("department").notNull(), subject: text("subject").notNull().default(""),
  priority: text("priority").notNull(), status: text("status").notNull(), assignedTeam: text("assigned_team").notNull(),
  assigneeId: text("assignee_id"), createdById: text("created_by_id").notNull(),
  createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(), dueAt: text("due_at").notNull(),
  revision: integer("revision").notNull().default(0), lastOperation: text("last_operation").notNull().default("seed"),
  escalated: integer("escalated").notNull().default(0),
}, (t) => [index("tickets_workspace_idx").on(t.workspaceId)]);
export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(), ticketId: text("ticket_id").notNull().references(() => tickets.id),
  authorId: text("author_id").notNull(), authorName: text("author_name").notNull(), authorRole: text("author_role").notNull(),
  body: text("body").notNull(), createdAt: text("created_at").notNull(),
}, (t) => [index("messages_ticket_idx").on(t.ticketId)]);
export const events = sqliteTable("events", {
  id: text("id").primaryKey(), ticketId: text("ticket_id").notNull().references(() => tickets.id),
  label: text("label").notNull(), actorName: text("actor_name").notNull(), createdAt: text("created_at").notNull(),
}, (t) => [index("events_ticket_idx").on(t.ticketId)]);
export const attachments = sqliteTable("attachments", {
  id: text("id").primaryKey(), ticketId: text("ticket_id").notNull().references(() => tickets.id),
  name: text("name").notNull(), size: integer("size").notNull(), type: text("type").notNull(),
  objectKey: text("object_key").notNull(), createdAt: text("created_at").notNull(),
}, (t) => [index("attachments_ticket_idx").on(t.ticketId)]);

// 0001_accounts.sql: password authentication for the local single-campus app.
// These timestamps are epoch milliseconds; helpdesk timestamps are ISO text.
export const authUsers = sqliteTable("auth_users", {
  id: text("id").primaryKey().notNull(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull(),
  team: text("team").notNull(),
  department: text("department").notNull(),
  passwordSalt: text("password_salt"),
  passwordHash: text("password_hash"),
  active: integer("active").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  check("auth_users_role_check", sql`${t.role} IN ('student', 'staff', 'coordinator')`),
  check("auth_users_active_check", sql`${t.active} IN (0, 1)`),
]);

export const authSessions = sqliteTable("auth_sessions", {
  tokenHash: text("token_hash").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
}, (t) => [
  index("auth_sessions_user_idx").on(t.userId),
  index("auth_sessions_expiry_idx").on(t.expiresAt),
]);

export const authCodes = sqliteTable("auth_codes", {
  codeHash: text("code_hash").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  purpose: text("purpose").notNull(),
  createdBy: text("created_by").notNull().references(() => authUsers.id),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  usedAt: integer("used_at"),
}, (t) => [
  index("auth_codes_user_idx").on(t.userId),
  check("auth_codes_purpose_check", sql`${t.purpose} IN ('invite', 'reset')`),
]);

// 0002_features.sql. Actor IDs remain text rather than auth-user foreign keys so
// the same ticket rules can also be exercised with isolated fictional personas.
export const notificationReads = sqliteTable("notification_reads", {
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  actorId: text("actor_id").notNull(),
  eventId: text("event_id").notNull().references(() => events.id),
  readAt: text("read_at").notNull(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.actorId, t.eventId] })]);

export const internalNotes = sqliteTable("internal_notes", {
  id: text("id").primaryKey().notNull(),
  ticketId: text("ticket_id").notNull().references(() => tickets.id),
  authorId: text("author_id").notNull(),
  authorName: text("author_name").notNull(),
  body: text("body").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [index("internal_notes_ticket_idx").on(t.ticketId)]);

export const ticketRatings = sqliteTable("ticket_ratings", {
  ticketId: text("ticket_id").primaryKey().notNull().references(() => tickets.id),
  authorId: text("author_id").notNull(),
  score: integer("score").notNull(),
  comment: text("comment").notNull().default(""),
  updatedAt: text("updated_at").notNull(),
}, (t) => [check("ticket_ratings_score_check", sql`${t.score} BETWEEN 1 AND 5`)]);

export const knowledgeArticles = sqliteTable("knowledge_articles", {
  id: text("id").primaryKey().notNull(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  title: text("title").notNull(),
  category: text("category").notNull(),
  body: text("body").notNull(),
  published: integer("published").notNull().default(0),
  authorId: text("author_id").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  index("knowledge_articles_workspace_idx").on(t.workspaceId),
  check("knowledge_articles_published_check", sql`${t.published} IN (0, 1)`),
]);

export const escalationLog = sqliteTable("escalation_log", {
  id: text("id").primaryKey().notNull(),
  ticketId: text("ticket_id").notNull().references(() => tickets.id),
  dueAt: text("due_at").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [unique("escalation_log_ticket_due_unique").on(t.ticketId, t.dueAt)]);
