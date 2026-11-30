import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createLocalAuth } from "../lib/local-auth.ts";

const ORIGIN = "http://127.0.0.1:5173";
const PASSWORD = "a strong student password";
const NEXT_PASSWORD = "a different strong password";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
type Options = { method?: string; body?: unknown; cookie?: string; origin?: string | null; site?: string; url?: string };

function fixture(t: { after: (fn: () => void) => void }) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(readFileSync(new URL("../drizzle/0001_accounts.sql", import.meta.url), "utf8"));
  const auth = createLocalAuth(db);
  t.after(() => db.close());
  const request = (path: string, options: Options = {}) => {
    const method = options.method ?? (options.body === undefined ? "GET" : "POST");
    const headers = new Headers();
    if (options.cookie) headers.set("cookie", options.cookie);
    if (method !== "GET") {
      if (options.origin !== null) headers.set("origin", options.origin ?? ORIGIN);
      headers.set("content-type", "application/json");
    }
    if (options.site) headers.set("sec-fetch-site", options.site);
    return new Request(`${options.url ?? ORIGIN}${path}`, { method, headers, ...(method === "GET" ? {} : { body: JSON.stringify(options.body ?? {}) }) });
  };
  async function api(path: string, options: Options = {}) {
    const response = await auth.handle(request(path, options));
    assert.ok(response, `Expected an auth response for ${path}`);
    const body = await response.json();
    const setCookie = response.headers.get("set-cookie");
    return { status: response.status, body, setCookie, cookie: setCookie?.split(";")[0] ?? "", headers: response.headers };
  }
  async function setup() {
    const result = await api("/api/auth/setup", { body: { name: "Campus Coordinator", email: "coordinator@campus.test", password: PASSWORD } });
    assert.equal(result.status, 201);
    return result;
  }
  async function student(email = "student@campus.test", extra: Record<string, unknown> = {}) {
    const result = await api("/api/auth/register", { body: { name: "Maya Iyer", email, password: PASSWORD, department: "CSE", ...extra } });
    assert.equal(result.status, 201);
    return result;
  }
  async function invite(coordinatorCookie: string, extra: Record<string, unknown> = {}) {
    const result = await api("/api/admin/users", { cookie: coordinatorCookie, body: { action: "invite", name: "Accounts Officer", email: "accounts@campus.test", role: "staff", team: "Accounts", department: "ALL", ...extra } });
    assert.equal(result.status, 201);
    return result;
  }
  return { db, auth, request, api, setup, student, invite };
}

test("first setup is atomic, creates one coordinator and stores hashed credentials only", async t => {
  const f = fixture(t);
  assert.deepEqual((await f.api("/api/auth/session")).body, { user: null, setupRequired: true, mode: "accounts" });
  const attempts = await Promise.all(["first", "second"].map(name => f.api("/api/auth/setup", { body: { name: `${name} Coordinator`, email: `${name}@campus.test`, password: PASSWORD } })));
  assert.deepEqual(attempts.map(result => result.status).sort(), [201, 409]);
  const success = attempts.find(result => result.status === 201)!;
  assert.equal(success.body.user.role, "coordinator");
  assert.equal(success.body.user.team, "Support Office");
  assert.equal(success.body.user.department, "ALL");
  assert.match(success.setCookie!, /HttpOnly; SameSite=Strict; Max-Age=28800/);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS total FROM auth_users").get()!.total, 1);
  const stored = f.db.prepare("SELECT * FROM auth_users").get()!;
  assert.equal(String(stored.password_salt).length, 32);
  assert.equal(String(stored.password_hash).length, 128);
  assert.notEqual(stored.password_hash, PASSWORD);
  const token = success.cookie.split("=")[1];
  assert.equal(f.db.prepare("SELECT token_hash FROM auth_sessions").get()!.token_hash, digest(token));
  assert.equal(success.body.user.password_hash, undefined);
  assert.equal((await f.api("/api/auth/session", { cookie: success.cookie })).body.setupRequired, false);
});

test("public registration cannot choose a privileged role and does not expose other students", async t => {
  const f = fixture(t);
  assert.equal((await f.api("/api/auth/register", { body: { name: "Early Student", email: "early@campus.test", password: PASSWORD, department: "CSE" } })).status, 409);
  const admin = await f.setup();
  const student = await f.student("STUDENT@campus.test", { role: "coordinator", team: "HOD" });
  const second = await f.student("other@campus.test");
  assert.equal(student.body.user.role, "student");
  assert.equal(student.body.user.team, "Student");
  assert.equal(student.body.user.email, "student@campus.test");
  const access = await f.auth.getAccess(f.request("/api/bootstrap", { cookie: student.cookie }));
  assert.equal(access?.workspaceId, "campus-local-v1");
  assert.equal(access?.mode, "accounts");
  assert.ok(access?.actors.some(actor => actor.id === admin.body.user.id));
  assert.ok(!access?.actors.some(actor => actor.id === second.body.user.id));
  assert.equal((await f.api("/api/admin/users", { cookie: student.cookie })).status, 403);
  assert.equal((await f.api("/api/admin/users", { cookie: student.cookie, body: { action: "invite", role: "coordinator", name: "Forged Admin", email: "fake@campus.test" } })).status, 403);
  assert.equal((await f.api("/api/auth/demo", { cookie: student.cookie, body: { actorId: admin.body.user.id } })).status, 404);
  assert.equal(await f.auth.getAccess(f.request("/api/bootstrap", { cookie: "sd-persona=coordinator" })), null);
});

test("login, logout, session expiry and HTTPS cookie flags are enforced", async t => {
  const f = fixture(t);
  await f.setup();
  const student = await f.student();
  assert.equal((await f.api("/api/auth/login", { body: { email: student.body.user.email, password: "incorrect password" } })).status, 401);
  assert.equal((await f.api("/api/auth/login", { body: { email: "missing@campus.test", password: PASSWORD } })).status, 401);
  const login = await f.api("/api/auth/login", { body: { email: student.body.user.email.toUpperCase(), password: PASSWORD }, url: "https://campus.test", origin: "https://campus.test" });
  assert.equal(login.status, 200);
  assert.match(login.setCookie!, /; Secure$/);
  assert.equal((await f.api("/api/auth/session", { cookie: login.cookie })).body.user.id, student.body.user.id);
  const logout = await f.api("/api/auth/logout", { body: {}, cookie: login.cookie });
  assert.equal(logout.status, 200);
  assert.match(logout.setCookie!, /Max-Age=0/);
  assert.equal(await f.auth.getAccess(f.request("/api/bootstrap", { cookie: login.cookie })), null);
  f.db.prepare("UPDATE auth_sessions SET expires_at=? WHERE user_id=?").run(Date.now() - 1, student.body.user.id);
  assert.equal((await f.api("/api/auth/session", { cookie: student.cookie })).body.user, null);
});

test("account writes require same-origin requests and ignore spoofed role cookies", async t => {
  const f = fixture(t);
  const payload = { name: "Campus Admin", email: "admin@campus.test", password: PASSWORD };
  assert.equal((await f.api("/api/auth/setup", { body: payload, origin: null })).status, 403);
  assert.equal((await f.api("/api/auth/setup", { body: payload, origin: "http://attacker.test" })).status, 403);
  assert.equal((await f.api("/api/auth/setup", { body: payload, site: "cross-site" })).status, 403);
  assert.equal((await f.api("/api/admin/users", { cookie: "sd-persona=coordinator" })).status, 401);
  assert.equal((await f.api("/api/auth/session")).body.setupRequired, true);
  assert.equal(await f.auth.handle(f.request("/api/tickets")), null);
});

test("coordinator invitation validates scope, is hashed, single-use and activates real staff", async t => {
  const f = fixture(t);
  const admin = await f.setup();
  const invalid = { action: "invite", name: "Faculty Staff", email: "faculty@campus.test", role: "staff", team: "Faculty", department: "ALL" };
  assert.equal((await f.api("/api/admin/users", { cookie: admin.cookie, body: invalid })).status, 400);
  const invited = await f.invite(admin.cookie);
  assert.equal(invited.body.user.active, false);
  assert.equal(invited.body.code.length, 32);
  assert.equal(f.db.prepare("SELECT code_hash FROM auth_codes").get()!.code_hash, digest(invited.body.code));
  assert.equal((await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "set-active", id: invited.body.user.id, active: true } })).status, 400);
  assert.equal((await f.api("/api/auth/login", { body: { email: invited.body.user.email, password: PASSWORD } })).status, 401);
  const accepted = await f.api("/api/auth/accept-invite", { body: { code: invited.body.code, password: PASSWORD, role: "coordinator" } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.user.role, "staff");
  assert.equal(accepted.body.user.team, "Accounts");
  assert.equal(accepted.body.user.active, true);
  assert.equal((await f.api("/api/auth/accept-invite", { body: { code: invited.body.code, password: NEXT_PASSWORD } })).status, 400);
  assert.equal((await f.api("/api/admin/users", { cookie: accepted.cookie })).status, 403);
  const users = (await f.api("/api/admin/users", { cookie: admin.cookie })).body.users;
  assert.equal(users.length, 2);
  assert.equal(users[1].password_hash, undefined);
});

test("reset revokes sessions and replaces old credentials; replacement code cancels prior code", async t => {
  const f = fixture(t);
  const admin = await f.setup();
  const student = await f.student();
  const reset = await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "reset", id: student.body.user.id } });
  assert.equal(reset.status, 200);
  assert.equal(await f.auth.getAccess(f.request("/api/bootstrap", { cookie: student.cookie })), null);
  const replaced = await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "reset", id: student.body.user.id } });
  assert.equal((await f.api("/api/auth/accept-invite", { body: { code: reset.body.code, password: NEXT_PASSWORD } })).status, 400);
  const accepted = await f.api("/api/auth/accept-invite", { body: { code: replaced.body.code, password: NEXT_PASSWORD } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.user.id, student.body.user.id);
  assert.equal((await f.api("/api/auth/login", { body: { email: student.body.user.email, password: PASSWORD } })).status, 401);
  assert.equal((await f.api("/api/auth/login", { body: { email: student.body.user.email, password: NEXT_PASSWORD } })).status, 200);
});

test("invitation acceptance is atomic under a double submission and rejects expired codes", async t => {
  const f = fixture(t);
  const admin = await f.setup();
  const invitation = await f.invite(admin.cookie);
  const accepted = await Promise.all([PASSWORD, NEXT_PASSWORD].map(password => f.api("/api/auth/accept-invite", { body: { code: invitation.body.code, password } })));
  assert.deepEqual(accepted.map(result => result.status).sort(), [200, 400]);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM auth_sessions WHERE user_id=?").get(invitation.body.user.id)!.count, 1);
  const other = await f.invite(admin.cookie, { email: "expired@campus.test" });
  f.db.prepare("UPDATE auth_codes SET expires_at=? WHERE code_hash=?").run(Date.now() - 1, digest(other.body.code));
  assert.equal((await f.api("/api/auth/accept-invite", { body: { code: other.body.code, password: PASSWORD } })).status, 400);
});

test("deactivation revokes sessions and reset codes, and protects own coordinator account", async t => {
  const f = fixture(t);
  const admin = await f.setup();
  const student = await f.student();
  assert.equal((await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "set-active", id: admin.body.user.id, active: false } })).status, 400);
  const reset = await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "reset", id: student.body.user.id } });
  assert.equal((await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "set-active", id: student.body.user.id, active: false } })).status, 200);
  assert.equal(await f.auth.getAccess(f.request("/api/bootstrap", { cookie: student.cookie })), null);
  assert.equal((await f.api("/api/auth/login", { body: { email: student.body.user.email, password: PASSWORD } })).status, 401);
  assert.equal((await f.api("/api/auth/accept-invite", { body: { code: reset.body.code, password: NEXT_PASSWORD } })).status, 400);
  assert.equal((await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "reset", id: student.body.user.id } })).status, 400);
  assert.equal((await f.api("/api/admin/users", { cookie: admin.cookie, body: { action: "set-active", id: student.body.user.id, active: true } })).status, 200);
  assert.equal((await f.api("/api/auth/login", { body: { email: student.body.user.email, password: PASSWORD } })).status, 200);
});

test("a second coordinator can deactivate another but cannot disable the remaining coordinator", async t => {
  const f = fixture(t);
  const first = await f.setup();
  const invitation = await f.invite(first.cookie, { name: "Second Coordinator", email: "second@campus.test", role: "coordinator", team: "HOD", department: "CSE" });
  const second = await f.api("/api/auth/accept-invite", { body: { code: invitation.body.code, password: PASSWORD } });
  assert.equal(second.body.user.team, "Support Office");
  assert.equal(second.body.user.department, "ALL");
  assert.equal((await f.api("/api/admin/users", { cookie: second.cookie, body: { action: "set-active", id: first.body.user.id, active: false } })).status, 200);
  assert.equal((await f.api("/api/admin/users", { cookie: first.cookie })).status, 401);
  assert.equal((await f.api("/api/admin/users", { cookie: second.cookie, body: { action: "set-active", id: second.body.user.id, active: false } })).status, 400);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM auth_users WHERE role='coordinator' AND active=1").get()!.count, 1);
});

test("password change requires the current password and revokes all prior sessions", async t => {
  const f = fixture(t);
  await f.setup();
  const student = await f.student();
  const login = await f.api("/api/auth/login", { body: { email: student.body.user.email, password: PASSWORD } });
  assert.equal((await f.api("/api/auth/change-password", { cookie: student.cookie, body: { currentPassword: "incorrect password", newPassword: NEXT_PASSWORD } })).status, 401);
  const changed = await f.api("/api/auth/change-password", { cookie: student.cookie, body: { currentPassword: PASSWORD, newPassword: NEXT_PASSWORD } });
  assert.equal(changed.status, 200);
  assert.equal(await f.auth.getAccess(f.request("/api/bootstrap", { cookie: student.cookie })), null);
  assert.equal(await f.auth.getAccess(f.request("/api/bootstrap", { cookie: login.cookie })), null);
  assert.equal((await f.auth.getAccess(f.request("/api/bootstrap", { cookie: changed.cookie })))?.actor.id, student.body.user.id);
  assert.equal((await f.api("/api/auth/login", { body: { email: student.body.user.email, password: PASSWORD } })).status, 401);
});

test("validation rejects malformed or oversized account inputs and duplicate canonical email", async t => {
  const f = fixture(t);
  await f.setup();
  const student = await f.student();
  const basic = { name: "Another Student", email: "another@campus.test", password: PASSWORD, department: "CSE" };
  for (const change of [{ password: "too short" }, { password: "x".repeat(129) }, { name: "X" }, { email: "invalid" }, { department: "ALL" }]) {
    assert.equal((await f.api("/api/auth/register", { body: { ...basic, ...change } })).status, 400);
  }
  assert.equal((await f.api("/api/auth/register", { body: { ...basic, email: ` ${student.body.user.email.toUpperCase()} ` } })).status, 409);
  assert.equal((await f.api("/api/auth/register", { body: { ...basic, extra: "x".repeat(16_384) } })).status, 413);
  assert.equal((await f.api("/api/auth/register", { body: [] })).status, 400);
});

test("bounded login throttling cannot be bypassed with alternate casing or unknown accounts", async t => {
  const f = fixture(t);
  await f.setup();
  for (let attempt = 0; attempt < 6; attempt++) {
    assert.equal((await f.api("/api/auth/login", { body: { email: attempt % 2 ? "MISSING@campus.test" : "missing@campus.test", password: PASSWORD } })).status, 401);
  }
  const limited = await f.api("/api/auth/login", { body: { email: "missing@campus.test", password: PASSWORD } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "900");
  for (let attempt = 7; attempt < 40; attempt++) {
    assert.equal((await f.api("/api/auth/login", { body: { email: `unknown${attempt}@campus.test`, password: "x".repeat(129) } })).status, 401);
  }
  assert.equal((await f.api("/api/auth/login", { body: { email: "coordinator@campus.test", password: PASSWORD } })).status, 429);
});
