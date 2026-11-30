# SupportDesk v1: architecture and source map

The primary deliverable is a local Node.js application with separate accounts, a React interface, SQLite persistence, and optional AI drafting. Start it with `node demo/server.mjs`. The built files are included; installation of development dependencies is needed only when editing and rebuilding source.

The earlier Vinext/Cloudflare demonstration remains in the repository. Its ChatGPT sign-in identifies the owner of a private demo workspace, where fictional profiles can be selected. That adapter does not implement the new local v1 account system. A successful local build does not establish that the hosted target is deployed or ready for real college accounts.

## Runtime boundaries

```mermaid
flowchart TD
    Browser["Browser: React interface"] --> HTTP["Node HTTP server"]
    HTTP --> Auth["Session and account checks"]
    Auth --> Rules["Ticket and feature handlers"]
    Rules --> SQL["SQLite database"]
    Rules --> Files["Local evidence files"]
    Rules --> Draft["Optional AI draft provider"]
    Timer["Minute deadline check"] --> SQL
```

The browser is an untrusted client. It displays role-specific controls, but the server decides whether an action is allowed. Local SQLite and uploads are accessible to the computer's owner; application permissions do not protect records from that administrator.

The server binds to `127.0.0.1`. It accepts its configured localhost hosts, restricts request size, serves an explicit list of static assets, and translates Node HTTP objects into web `Request` and `Response` objects. `.env` is loaded on startup. A timer runs deadline maintenance at startup and approximately every minute while the process remains running.

## Application source map

| File | Main code and purpose |
| --- | --- |
| `scripts/local-demo.ts` | Starts HTTP, loads configuration, creates storage and application services, serves built assets, runs maintenance, and closes the database during shutdown |
| `lib/application.ts` | `createApplication()` composes authentication, the ticket handler, feature extensions, AI drafting, health response, and `runMaintenance()` |
| `lib/local-auth.ts` | `createLocalAuth()` exposes `handle()` for account endpoints and `getAccess()` for trusted account/role context; internal helpers validate credentials, hash passwords, issue sessions, and create invitation/reset codes |
| `lib/server-core.ts` | `createHandler()` creates the ticket API; `context()` supplies workspace and actor, `loadTicket()` checks access, `ticketAction()` handles actions, `updateTicket()` performs revision-checked writes, and `addAttachment()` checks and stores evidence |
| `lib/domain.ts` | Types and pure rules: `canAccessTicket()`, `canManageTicket()`, `routeTicket()`, `nextDueAt()`, and `validateTicketInput()`; also retains legacy fictional actors/sample tickets |
| `lib/desk-features.ts` | `handleFeatures()` routes notes, ratings, articles, notifications, reports, and assignment changes; `runEscalations()` records overdue deadlines once per ticket/deadline pair |
| `lib/ai-drafts.ts` | `getAiConfiguration()` validates provider configuration, `selectDraftArticles()` selects relevant published excerpts, and `createAiDraft()` requests and bounds a staff-review draft |
| `lib/local-storage.ts` | `LocalDatabase` applies migrations and batches transactional SQL; `LocalStatement` adapts prepared SQL calls; `FileBucket` stores upload bytes under hashed filenames |
| `lib/guides.ts` | Static sample help content and `responseTemplate()`; these deterministic templates are separate from model-generated text |
| `app/supportdesk-client.tsx` | `SupportDeskClient` mounts the account gate; `WorkspaceClient`, `NewRequest`, `TicketDetail`, and `RoutingView` handle the main interface; `api()`/`post()` communicate with the server |
| `app/auth-gate.tsx` | `AuthGate`, `AuthSessionGate`, and `AuthForm` load sessions and handle setup/sign-in/signup/code acceptance; `AccountSettings` changes passwords; `StartupBoundary` provides rendering-error recovery |
| `app/supportdesk-features.tsx` | `NotificationsView`, `ReportsView`, `KnowledgeView`, and `UsersView` provide screens; `InternalNotes`, `ResolutionRating`, and `TicketAssignment` provide ticket tools; `featureApi()` sends requests |
| `app/globals.css` | Layout, spacing, colours, status treatments, and responsive rules |
| `scripts/demo-entry.tsx` | Mounts the portable React interface into the page's root element |
| `scripts/build-demo.mjs` | Bundles the browser and Node server and creates `demo/index.html` |
| `scripts/demo-build-config.mjs` | Selects matching React/ReactDOM roots and checks the bundle contains one runtime of each |
| `scripts/check-demo.mjs` | Runs the focused offline rendering regression check |
| `scripts/run-local.mjs` / `scripts/test.mjs` | Build-once development launcher and discovery/runner for `tests/*.test.ts` |
| `demo/` | Generated browser JavaScript/CSS, HTML entry, and runnable `server.mjs`; edit source and rebuild instead of editing these outputs |
| `start-supportdesk.cmd` | Windows launcher for the portable server |
| `.env.example` | Nonsecret configuration template; copy to `.env` and supply local values as needed |
| `package.json` / `package-lock.json` | Script names, dependency declarations, and locked installation data |
| `tests/` | Domain, API, authentication, feature, AI, and application/storage checks; test filenames identify their scope |
| `docs/VALIDATION.md` | Record of completed verification and unresolved limitations for the supplied version |

The legacy hosted path is `app/page.tsx` → `app/chatgpt-auth.ts`, and `app/api/[...path]/route.ts` → `lib/server.ts` → shared ticket logic. `app/layout.tsx`, `worker/index.ts`, framework configuration, and connector support files belong to that path. `components/`, `hooks/`, and `vendor/` contain shared scaffold/support code; start learning with the application files above.

Some helpers are nested within a factory function rather than exported. Search for the function name inside its file. A factory such as `createHandler()` receives dependencies once and returns a handler that can reuse them across requests. This makes the same ticket logic testable with controlled storage.

## Database structure and migrations

`drizzle/0000_curious_clint_barton.sql` creates the original ticket tables. `0001_accounts.sql` adds local authentication. `0002_features.sql` adds feature tables and the ticket escalation field. The local adapter applies ordered migrations according to SQLite's `user_version`. It backs up an existing older database before applying additional migrations. A complete user backup must also include uploaded files.

`db/schema.ts` describes the combined current structure. Ordered SQL is the canonical migration history. Read `db/README.md` before schema changes: the legacy Drizzle snapshot covers only migration 0000, so blindly generating and applying migrations can duplicate existing structures.

```mermaid
erDiagram
    workspaces ||--o{ tickets : contains
    tickets ||--o{ messages : contains
    tickets ||--o{ events : records
    events ||--o{ notification_reads : tracks
```

A ticket also has many attachments, private notes, and escalation entries, plus at most one current rating. Accounts are linked separately: `auth_users` has many `auth_sessions` and `auth_codes`. Codes also record the coordinator who issued them. `knowledge_articles` belongs to a workspace. Actor identifiers on ticket data represent application relationships; the original ticket schema does not declare all of them as foreign keys to `auth_users`, because legacy demo actors also exist.

| Stored information | Meaning |
| --- | --- |
| `tickets.revision` | Counter used to reject stale changes |
| `tickets.last_operation` | Identifier connecting an accepted change to its related history/message writes |
| `tickets.due_at` | Resolution target: normal 72 elapsed hours, urgent 24; no pause while awaiting the student |
| `escalation_log` unique ticket/deadline | Prevents a repeated timer tick from producing the same escalation again |
| `notification_reads` composite key | Records that one actor read one event in one workspace |
| `ticket_ratings` ticket primary key | Allows one current rating per ticket, updated by its student author |
| `auth_users.password_salt/password_hash` | scrypt verification data; not the plaintext password |
| `auth_sessions.token_hash` | SHA-256 hash of the random browser session token |

The local account workspace is `campus-local-v1`. Old portable demonstration records remain in `local-demo-owner`; the upgrade does not turn fictional profiles into registered users.

## Authentication and access

The first setup creates one coordinator. Public registration always creates a student. A coordinator can create staff/coordinator invitations and issue reset codes. An invitation determines the account's role, team, and department; acceptance supplies a password. Codes expire after 24 hours and are single-use. Passwords must contain 10–128 characters under the implemented validation.

Passwords use scrypt with a random salt. Session tokens are random, with only their hashes stored server-side. Sessions expire after eight hours. The cookie is `HttpOnly` and `SameSite=Strict`; `Secure` is added for HTTPS. Account writes require matching origin. In-memory attempt limits reduce repeated authentication requests, but reset when the process restarts.

Student ticket access requires creator ownership. Staff access requires the permitted team and department. Coordinators can access ordinary requests. Restricted teaching concerns remain limited to their student author and the eligible HOD. Attachment downloads, internal notes, reports, and notifications reuse ticket access checks. The accounts path rejects legacy persona switching.

## Ticket lifecycle

```mermaid
stateDiagram-v2
    [*] --> Open: Student submits
    Open --> InProgress: Staff starts
    InProgress --> AwaitingStudent: Staff requests details
    AwaitingStudent --> InProgress: Student replies
    InProgress --> Resolved: Staff sends outcome
    AwaitingStudent --> Resolved: Staff sends outcome
    Open --> Resolved: Staff sends outcome
    Resolved --> Open: Reopen with reason
```

This is a representative workflow. Permitted staff status actions can also move active requests among Open, In progress, and Awaiting student. Resolving requires a public staff reply; reopening requires a reason. A student cannot resolve a request by submitting a staff status value.

For creation, the browser sends validated-looking form values, then the server validates them again. The server sets ownership, status, assignment, timestamps, deadline, and reference. Ticket creation and its activity event are grouped into a database batch. For later actions, the supplied revision must match; SQL checks it again when writing. A conflicting update returns `409` for the UI to explain.

## API map

| Route | Responsibility |
| --- | --- |
| `GET /api/health` | Local service health/version |
| `GET /api/auth/session` | Current account and first-setup state |
| `POST /api/auth/setup`, `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` | Coordinator bootstrap and account sessions |
| `POST /api/auth/accept-invite`, `/api/auth/change-password` | Invite/reset acceptance and password change |
| `GET/POST /api/admin/users` | Coordinator list, invitation, reset, and active-state actions |
| `GET /api/workspace` | Trusted actor, accessible queue, routing, static guides, and safe AI configuration |
| `POST /api/tickets` | Student creates a ticket |
| `GET/POST /api/tickets/:id` | Read detail or perform claim/status/reply/reopen/template/AI-draft action |
| `POST /api/tickets/:id/attachments` | Upload evidence |
| `GET /api/attachments/:id` | Authorised evidence download |
| `GET/POST /api/tickets/:id/notes`, `/api/tickets/:id/rating` | Private notes and student feedback |
| `POST /api/tickets/:id/manage` | Permitted assignment/team/priority changes |
| `POST /api/routing` | Coordinator updates defaults for future tickets |
| `GET/POST /api/articles`, `/api/notifications` | Knowledge management and event-derived notification/read state |
| `GET /api/reports`, `/api/reports.csv` | Staff summaries and export of accessible tickets |

The current ticket interface creates, reads, and updates workflow records. It does not expose arbitrary ticket deletion as a general CRUD feature. Preserving ticket history is part of this version's behaviour.

## AI and reporting limits

AI retrieval uses English token overlap and category filtering, with up to three published article excerpts. It is lexical retrieval, not embeddings or vector search. The provider receives the ticket title, description, category, and selected excerpts; it receives no attachment bytes, private notes, or complete message history from this module. Teaching concerns are excluded. Source labels identify supplied references, not independently verified model citations.

The AI module has no publishing or database-write capability. It bounds response size, uses a timeout, and returns explicit errors without silently claiming a fixed template was model-generated. Staff must review and send any draft. Prompts reduce some risks but do not guarantee factual answers.

Report averages use the implemented local dataset. Resolution hours are computed from creation to the current `updatedAt` of currently resolved tickets, not from a separate business-hours or first-resolution clock. Mean ratings use rated, currently resolved, accessible tickets. CSV includes accessible ticket metadata and guards formula-like cell values; it does not export the full private-note conversation.

The workspace currently limits creation to 500 requests. No production-capacity claim follows from that limit. Browser accessibility, real provider behaviour, hosting, institutional integration, and load characteristics require their own verification; consult the validation record for what was actually checked.
