# SupportDesk — Campus Support Management

**Developer: Varshith Tuduru** · Version 1.0.0

A full-stack college helpdesk that brings student requests, staff responses, and resolution history into one place. Students submit requests; Accounts, Administration, Faculty, Lab Support, and HOD staff investigate them. Optional AI prepares response drafts for staff to review before sending.

Built with **React, TypeScript, Node.js, and SQLite**. The included portable build runs locally without installing packages or configuring a cloud database.

## Why this project?

A student with a fee discrepancy, certificate request, or laboratory issue needs to know where to ask, who is handling the request, and what happened next. SupportDesk routes each request to a responsible team and keeps its conversation, evidence, status, and outcome together.

This repository is a local learning and portfolio application. It demonstrates account authentication, server-side permissions, ticket workflows, persistent storage, and optional human-reviewed AI assistance.

## User roles

| Role | Main actions |
| --- | --- |
| Student | Register, submit requests, attach evidence, follow replies, rate a resolution, and reopen a request |
| Staff | Handle requests allowed by team and department, claim work, add private notes, and send reviewed responses |
| Coordinator | Set up the campus workspace, invite staff, manage access and routing, publish help articles, and review permitted reports |
| HOD | Handle restricted teaching concerns within the permitted department scope |

## Start here

1. Use Node.js 22.13 or newer.
2. Download this repository using **Code → Download ZIP**, extract it, and open the folder containing `package.json`. If you already have the supplied project folder, open that folder instead.
3. On Windows, double-click `start-supportdesk.cmd`. Alternatively, run `node demo/server.mjs` in that folder.
4. Keep the terminal open. Visit http://127.0.0.1:5173 in your browser.
5. On the first visit, create your coordinator account with your own name, email, and password. There is no default password.

The compiled app needs no package installation, API key, or cloud account. It runs on this computer only. Use fictional data while learning; this is not an institutional deployment or a verified college enrolment service.

```sh
node --version
node demo/server.mjs
```

Keep the server running while using the application. Press **Ctrl+C** in its terminal to stop it. Starting it again from the same folder preserves your saved records.

For the code, database, and API reference, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Included workflows

- Coordinator setup, student registration, login/logout, password changes, staff invitations, coordinator-managed resets, and account activation/deactivation.
- Individual sessions and server-enforced student, staff, team, and department permissions. Teaching concerns are restricted to their requester and the appropriate HOD.
- Ticket submission, category routing, assignment, priority, search/filtering, attachments, progress, reviewed replies, resolution, reopening, and activity history.
- Private staff notes, student ratings after resolution, in-app notifications and read state.
- Coordinator-managed knowledge articles, drafts/publication, and search.
- Staff dashboards, scoped analytics, and CSV reports.
- Resolution targets of 24 elapsed hours for urgent tickets and 72 for normal tickets. While the server runs, a one-minute job flags overdue tickets and records an escalation event once per deadline. It does not change the team or send email.
- Fixed response templates without AI, plus optional OpenAI or local Ollama drafts based on relevant published articles. AI is off by default and unavailable for teaching concerns.

## Example workflow

1. As coordinator, open **Users**, invite an **Accounts** staff member for **ALL** departments, and copy the one-time code shown.
2. Sign out. Choose account activation, enter the code, and choose a staff password. Sign out again.
3. Register a student account in CSE. Submit a fictional fee discrepancy and note its ticket reference.
4. Sign in as the Accounts member. Open the ticket, add a private note, and prepare a template or write a reply. Select **Resolved**, review your words, and send the approved reply.
5. Sign in as the student. Read the response, give feedback, or reopen the request with a reason.
6. Try a second student account. It must not see the first student's ticket.

Use separate browser profiles or normal/incognito windows for simultaneous logins. Two normal tabs share one session cookie.

## Technologies

| Part | Implementation |
| --- | --- |
| Interface | React, TypeScript, CSS, Lucide icons |
| Build | esbuild with explicit React/ReactDOM aliases |
| Server | Node.js HTTP server and standard Request/Response adapters |
| Database | SQLite using Node's built-in node:sqlite; ordered SQL migrations |
| Accounts | scrypt password hashing, hashed session tokens, HttpOnly cookies |
| Evidence | Private local files, database metadata, and permission checks |
| Optional AI | OpenAI Chat Completions or Ollama chat API |
| Tests | Node test runner, actual SQLite, HTTP handlers, mocked AI responses |

`lib/application.ts` connects the components. `lib/local-auth.ts` handles accounts. `lib/server-core.ts` handles tickets; `lib/desk-features.ts` adds staff tools; `lib/ai-drafts.ts` handles optional drafts. `lib/domain.ts` holds shared permissions, routing, validation, and types. `app/supportdesk-client.tsx`, `app/auth-gate.tsx`, and `app/supportdesk-features.tsx` implement the screens. The architecture guide explains each module and endpoint.

## Repository guide

| Path | What it contains |
| --- | --- |
| `app/` | React screens, account forms, and styles |
| `lib/` | Authentication, ticket rules, API handlers, storage, and AI adapters |
| `drizzle/` | Ordered SQL migrations used by the local database |
| `db/` | Database schema reference and migration notes |
| `scripts/` | Local server, build tools, and test runner |
| `demo/` | Included runnable browser and server bundles |
| `tests/` | Domain, authentication, API, AI, storage, and startup tests |
| `docs/` | Architecture reference and validation record |
| `.env.example` | Configuration template without private credentials |

A normal request travels from a React form to the Node.js API, through authentication and permission checks, and into SQLite. The response updates the browser. Uploaded files are stored separately and downloaded through permission-checked endpoints.

## Edit and rebuild

Skip installation to run the included build. To change the source, install development dependencies, build, and start:

```sh
npm ci
npm run build
npm start
```

After editing source, stop the server, rebuild, restart, and refresh the browser. `npm run dev` builds and starts the local app; it does not hot-reload later edits. Keep source and `demo/` together. The shipped bundle uses React/ReactDOM 18.3.1; a normal dependency install uses the matching versions declared in package.json. The build rejects mixed React installations.

Run the domain, authentication, API, AI, migration, and persistence tests without installing dependencies:

```sh
npm test
```

With development dependencies installed, run the startup rendering regression check:

```sh
npm run test:demo
```

The earlier Vinext/Cloudflare starter and `cloud:*` scripts remain for reference. They are a separate legacy demo target, not the local v1 account server. Its ChatGPT sign-in/profile selector is not college authentication. New account features have not been deployed through that target. Use the local commands above.

## Optional AI

Copy `.env.example` to `.env` and select a provider and supported model. For OpenAI, enter your API key only in that local file. For Ollama, choose an installed local model on this computer. Restart the server after changing configuration.

A coordinator must publish relevant articles first. A staff member explicitly requests a draft. Ticket title/description/category and selected article excerpts go to the configured provider; attachments, profile fields, and conversation history are excluded. Free text can still contain personal information. The result requires review and is not a verified policy statement or payment action. Manual replies and templates work when AI is disabled or unavailable.

## Data and upgrades

Accounts, sessions, tickets, and uploads live in `.supportdesk-data` inside the project folder. Stop the server before backing up or moving that entire directory. Never commit it or `.env` to Git. Startup applies ordered SQL migrations and makes a pre-migration backup of existing databases. Read [db/README.md](db/README.md) before changing the schema.

To upgrade from 0.1.x, stop the old server, extract v1 into a new folder, and optionally copy the old `.supportdesk-data` into it before starting. Sample-persona records remain in their legacy workspace; they are not reassigned to new accounts. V1 starts a separate shared campus workspace.

## Scope and verification

This is a local, single-campus portfolio release with a 500-ticket workspace limit. It has real local accounts and persistence, but does not verify college membership/email, send outbound email, process payments, issue certificates, modify official attendance, or connect to CampX. In-app updates appear when the relevant screen loads or refreshes; there is no WebSocket service. Resolution targets use elapsed hours and do not pause while waiting for a student.

[docs/VALIDATION.md](docs/VALIDATION.md) records actual checks and their limits. Backend and rendering tests do not replace browser acceptance testing or production deployment review.

## Documentation

- [Architecture, database, and API reference](docs/ARCHITECTURE.md)
- [Validation record](docs/VALIDATION.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)

## Developer

**Varshith Tuduru**

College full-stack development project focused on understanding and demonstrating a complete student support workflow.
