# SupportDesk 1.0 validation

Checked on 30 November 2026 with Node.js 22.23.3 on Windows.

## Passed

- 68 domain, authentication, ticket API, feature API, AI-adapter, application-composition, storage, migration, and persistence tests passed together. A subsequent compiled-server startup test also passed: **69 automated tests total**, with no skipped test in the shipped-build run.
- The real account exercise covered coordinator setup, staff invitation, student registration, routing to actual staff account IDs, private notes, staff-reviewed resolution, student rating, notifications, reports, and logout.
- Restart tests verified persisted sessions, tickets, assignments, and private attachment bytes. Upgrade tests preserved legacy records, verified the pre-migration backup, and checked rollback on a failed migration.
- The portable frontend and Node.js backend bundles built successfully. Their dependency guard confirms a single React runtime with matching ReactDOM 18.3.1.
- The actual React application rendered its startup screen in the focused regression test. Its custom UI modules passed a strict TypeScript check using the available offline toolchain.
- The compiled server started in a fresh temporary directory, initialised database version 3, and shut down after the check. It did not create a default account or require a cloud service.
- All 13 Drizzle schema-reference tables were compared with the fully migrated SQLite database for columns, types, nullability, defaults, keys, foreign keys, named-index columns, and check counts. Ordered SQL migrations remain the canonical database setup.

## Limits of these checks

- Browser click-through, visual layout, keyboard interaction, and responsive-device testing could not be completed through this environment's browser access. The [README example workflow](../README.md#example-workflow) provides a manual acceptance walkthrough. Server rendering is not a browser end-to-end test.
- OpenAI and Ollama responses were mocked in automated tests. No live model, API key, provider availability, or output quality was evaluated. AI is disabled by default.
- The standard dependency installation and legacy Vinext/Cloudflare build remain unverified because package/network access failed in this environment. The downloadable local app uses an independently built Node.js/React bundle and does not need package installation to run.
- No online deployment, institutional SSO, email verification, outbound email, real payment, official attendance update, or CampX integration was performed.

## Reproduce

From the extracted project folder:

```sh
npm test
```

The suite needs Node.js 22.13 or newer. It uses temporary test databases and does not modify the application's saved workspace. The compiled-startup test uses localhost port 5197; stop another process on that port if it is already occupied. It is skipped in a source checkout that has not built demo/server.mjs yet.

With development dependencies installed:

```sh
npm run build
npm run test:demo
```

The prepared bundle was built using cached React/ReactDOM 18.3.1 and Lucide React 0.462.0. A standard package installation uses the versions declared in package.json; the runtime-alias check requires matching React and ReactDOM and prevents the mixed-runtime defect found in release 0.1.0.
