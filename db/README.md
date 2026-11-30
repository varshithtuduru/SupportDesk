# Database schema and migrations

The **ordered SQL files in `drizzle/` are the canonical database history**. `db/schema.ts` is a TypeScript reference for their combined result. It includes the helpdesk, account, and extended-feature tables, including checks, indexes, keys, defaults, and foreign-key delete rules.

Apply the files in this order:

| Order | File | What it adds |
| --- | --- | --- |
| 1 | `drizzle/0000_curious_clint_barton.sql` | Workspaces, tickets, messages, activity events, and attachment metadata |
| 2 | `drizzle/0001_accounts.sql` | Local account credentials, sessions, and invitation/reset codes |
| 3 | `drizzle/0002_features.sql` | Escalation flag, notification reads, internal notes, ratings, articles, and escalation history |

The Node.js application applies pending files automatically through `lib/local-storage.ts`. It sorts the SQL filenames, applies each migration in a transaction, and stores the count of completed migrations in SQLite's `PRAGMA user_version`. A fresh database finishes these three files at version `3`. Existing local data is backed up before an upgrade, and a failed migration rolls back without advancing that version.

The application owns this migration count; do not manually change `user_version`. Do not rerun all files on an existing database. In particular, migration `0002` adds a column and is intentionally not repeatable. The `IF NOT EXISTS` statements in `0001` do not make the entire migration sequence safe to replay.

## Add a later database change

1. Inspect the current SQL files and `schema.ts` before changing the schema.
2. Add a new file with the next sequential prefix, such as `0003_description.sql`. Use a filename that sorts after every existing migration.
3. Update `schema.ts` to describe the resulting database. Keep nullable fields, defaults, indexes, foreign keys, and check/unique constraints consistent with the SQL.
4. Test the full sequence on a fresh temporary database and the new migration on a copy of the previous version containing representative data. Check that records survive and that invalid data is rejected as intended.
5. Keep all previous migration filenames and contents unchanged after release. The local migration runner tracks their ordered position, so inserting, renaming, or removing an earlier file can apply the wrong migration to an existing database.

Schema constraints have descriptive names in the Drizzle reference even where the hand-authored SQLite statements use unnamed constraints. The required column values and constraint behaviour are the same; the SQL files determine the installed database.

## Drizzle generation is not the current migration workflow

The existing `drizzle/meta/` journal and snapshot describe **only migration `0000`**. Migrations `0001` and `0002` were written as SQL and are not represented in that legacy snapshot.

**Do not run `npm run db:generate` and apply its output blindly.** Comparing the complete reference schema with the old snapshot would propose already-existing account and feature tables, potentially including another `escalated` column. Neither running generation nor editing `schema.ts` applies a safe upgrade by itself.

If the project later adopts automatic Drizzle generation, first reconcile a baseline covering every already-applied migration in a separate temporary directory. Review the generated schema against a fully migrated SQLite database and ensure a no-change generation produces no new SQL. Validate both fresh installation and upgrade before replacing the migration workflow. Do not invent journal entries solely to hide differences.

For a Cloudflare D1 deployment, use a separate reviewed migration process that applies the same pending SQL in order and records which files have run. The local SQLite `user_version` tracking described above is not a claim that hosted D1 deployments have been migrated automatically.

## Data conventions

- Helpdesk timestamps are ISO date strings. Account session/code timestamps are integer epoch milliseconds; account creation/update timestamps remain ISO strings.
- `active`, `published`, and `escalated` are stored as integers. The application converts flags to booleans where its API requires that representation.
- A notification read is unique for `(workspace_id, actor_id, event_id)`. An escalation is unique for `(ticket_id, due_at)`.
- A ticket has at most one current rating. Internal notes are separate from public messages and activity.
- `auth_sessions.user_id` and `auth_codes.user_id` delete with their account. `auth_codes.created_by` uses the default restrictive foreign-key behaviour.
- Existing helpdesk actor identifiers intentionally remain plain text so the rule layer also supports fictional demo profiles. Account access is enforced by the application; the presence of an actor ID alone does not grant a role.
