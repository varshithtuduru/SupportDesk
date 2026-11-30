import type { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { DEPARTMENTS, TEAMS, type Actor, type Role, type Team } from "./domain.ts";

const SESSION_MS = 8 * 60 * 60 * 1000;
const CODE_MS = 24 * 60 * 60 * 1000;
const COOKIE = "sd-session";
const hashToken = (value: string) => createHash("sha256").update(value).digest("hex");
type DbUser = { id: string; email: string; name: string; role: Role; team: Team | "Student"; department: string; password_salt: string | null; password_hash: string | null; active: number; created_at: string; updated_at: string };
type DbCode = { code_hash: string; user_id: string; purpose: "invite" | "reset"; expires_at: number; used_at: number | null };
type Access = { workspaceId: "campus-local-v1"; actor: Actor; actors: Actor[]; viewerName: string; mode: "accounts" };

class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
}
function actorFor(user: DbUser): Actor {
  const initials = user.name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  return { id: user.id, name: user.name, role: user.role, team: user.team, department: user.department, initials };
}
function publicUser(user: DbUser) { return { ...actorFor(user), email: user.email, active: user.active === 1, createdAt: user.created_at }; }
function emailValue(value: unknown): string {
  if (typeof value !== "string") throw new AuthError(400, "Enter a valid email address.");
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthError(400, "Enter a valid email address.");
  return email;
}
function nameValue(value: unknown): string {
  if (typeof value !== "string" || value.trim().length < 2 || value.trim().length > 80) throw new AuthError(400, "Use a name between 2 and 80 characters.");
  return value.trim().replace(/\s+/g, " ");
}
function passwordValue(value: unknown): string {
  if (typeof value !== "string" || value.length < 10 || value.length > 128 || Buffer.byteLength(value, "utf8") > 512) {
    throw new AuthError(400, "Use a password between 10 and 128 characters.");
  }
  return value;
}
function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key));
  });
}
async function passwordRecord(password: string) {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: (await derive(password, salt)).toString("hex") };
}
async function passwordMatches(user: DbUser | null, password: unknown): Promise<boolean> {
  if (typeof password !== "string" || password.length > 128 || Buffer.byteLength(password, "utf8") > 512) return false;
  // Unknown accounts still perform the same expensive operation.
  const actual = await derive(password, user?.password_salt ?? "00000000000000000000000000000000");
  const expected = Buffer.from(user?.password_hash ?? "00".repeat(64), "hex");
  return expected.length === actual.length && timingSafeEqual(actual, expected) && !!user?.password_hash;
}

export function createLocalAuth(db: DatabaseSync) {
  const limits = new Map<string, { count: number; expires: number }>();
  function limit(key: string, maximum: number, windowMs = 15 * 60 * 1000) {
    const now = Date.now();
    for (const [entry, value] of limits) if (value.expires <= now) limits.delete(entry);
    const value = limits.get(key) ?? { count: 0, expires: now + windowMs };
    value.count++;
    limits.set(key, value);
    if (value.count > maximum) throw new AuthError(429, "Too many attempts. Please wait before trying again.");
  }
  function transaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try { const value = work(); db.exec("COMMIT"); return value; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function byId(id: string): DbUser | null { return (db.prepare("SELECT * FROM auth_users WHERE id=?").get(id) as DbUser | undefined) ?? null; }
  function byEmail(email: string): DbUser | null { return (db.prepare("SELECT * FROM auth_users WHERE email=?").get(email) as DbUser | undefined) ?? null; }
  function setupRequired(): boolean { return Number(db.prepare("SELECT COUNT(*) AS count FROM auth_users").get()!.count) === 0; }
  function cookie(request: Request, token: string, clear = false) {
    return `${COOKIE}=${clear ? "" : token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : SESSION_MS / 1000}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`;
  }
  function sessionToken(request: Request) {
    return request.headers.get("cookie")?.match(/(?:^|;\s*)sd-session=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1] ?? null;
  }
  function signedIn(request: Request): DbUser | null {
    const token = sessionToken(request);
    if (!token) return null;
    const now = Date.now();
    const found = db.prepare("SELECT u.* FROM auth_users u JOIN auth_sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1 AND u.password_hash IS NOT NULL").get(hashToken(token), now) as DbUser | undefined;
    return found ?? null;
  }
  function issueSession(userId: string): string {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    db.prepare("DELETE FROM auth_sessions WHERE expires_at<=?").run(now);
    db.prepare("INSERT INTO auth_sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)").run(hashToken(token), userId, now, now + SESSION_MS);
    return token;
  }
  function requireUser(request: Request): DbUser {
    const user = signedIn(request);
    if (!user) throw new AuthError(401, "Please sign in to continue.");
    return user;
  }
  function requireCoordinator(request: Request): DbUser {
    const user = requireUser(request);
    if (user.role !== "coordinator") throw new AuthError(403, "Only a coordinator can manage accounts.");
    return user;
  }
  function issueCode(userId: string, coordinatorId: string, purpose: "invite" | "reset") {
    const code = randomBytes(24).toString("base64url");
    const now = Date.now();
    db.prepare("UPDATE auth_codes SET used_at=? WHERE user_id=? AND used_at IS NULL").run(now, userId);
    db.prepare("INSERT INTO auth_codes (code_hash,user_id,purpose,created_by,created_at,expires_at) VALUES (?,?,?,?,?,?)").run(hashToken(code), userId, purpose, coordinatorId, now, now + CODE_MS);
    return code;
  }
  async function data(request: Request): Promise<Record<string, unknown>> {
    if (Number(request.headers.get("content-length") ?? 0) > 16_384) throw new AuthError(413, "The account request is too large.");
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > 16_384) throw new AuthError(413, "The account request is too large.");
    try {
      const parsed = JSON.parse(text || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch { throw new AuthError(400, "Send valid account details."); }
  }
  function ensureOrigin(request: Request) {
    const origin = request.headers.get("origin");
    if (!origin || origin !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
      throw new AuthError(403, "Submit account changes from this SupportDesk window.");
    }
  }
  function insertUser(input: { name: string; email: string; role: Role; team: Team | "Student"; department: string }, credentials?: { salt: string; hash: string }) {
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare("INSERT INTO auth_users (id,email,name,role,team,department,password_salt,password_hash,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id, input.email, input.name, input.role, input.team, input.department, credentials?.salt ?? null, credentials?.hash ?? null, credentials ? 1 : 0, now, now);
    return byId(id)!;
  }
  async function getAccess(request: Request): Promise<Access | null> {
    const user = signedIn(request);
    if (!user) return null;
    const staff = db.prepare("SELECT * FROM auth_users WHERE active=1 AND password_hash IS NOT NULL AND role!='student' ORDER BY name").all() as DbUser[];
    return { workspaceId: "campus-local-v1", actor: actorFor(user), actors: [actorFor(user), ...staff.filter(member => member.id !== user.id).map(actorFor)], viewerName: user.name, mode: "accounts" };
  }

  async function handle(request: Request): Promise<Response | null> {
    const path = new URL(request.url).pathname.replace(/\/$/, "");
    if (!path.startsWith("/api/auth/") && path !== "/api/admin/users") return null;
    try {
      if (request.method === "GET" && path === "/api/auth/session") {
        const user = signedIn(request);
        return json({ user: user ? publicUser(user) : null, setupRequired: setupRequired(), mode: "accounts" });
      }
      if (request.method === "GET" && path === "/api/admin/users") {
        requireCoordinator(request);
        const users = db.prepare("SELECT * FROM auth_users ORDER BY created_at,name").all() as DbUser[];
        return json({ users: users.map(publicUser) });
      }
      if (request.method !== "POST") throw new AuthError(405, "Method not supported.");
      ensureOrigin(request);
      const input = await data(request);

      if (path === "/api/auth/setup") {
        limit("setup", 8);
        if (!setupRequired()) throw new AuthError(409, "The first coordinator has already been created. Sign in instead.");
        const name = nameValue(input.name), email = emailValue(input.email);
        const credentials = await passwordRecord(passwordValue(input.password));
        const result = transaction(() => {
          if (!setupRequired()) throw new AuthError(409, "The first coordinator has already been created. Sign in instead.");
          const user = insertUser({ name, email, role: "coordinator", team: "Support Office", department: "ALL" }, credentials);
          return { user, token: issueSession(user.id) };
        });
        return json({ user: publicUser(result.user) }, 201, { "Set-Cookie": cookie(request, result.token) });
      }
      if (path === "/api/auth/register") {
        limit("register", 12, 60 * 60 * 1000);
        if (setupRequired()) throw new AuthError(409, "A coordinator must set up the campus first.");
        const name = nameValue(input.name), email = emailValue(input.email), password = passwordValue(input.password);
        if (typeof input.department !== "string" || !(DEPARTMENTS as readonly string[]).includes(input.department)) throw new AuthError(400, "Choose a valid department.");
        const department = input.department;
        if (byEmail(email)) throw new AuthError(409, "That email already has an account or invitation. Sign in or contact the coordinator.");
        const credentials = await passwordRecord(password);
        const result = transaction(() => {
          if (byEmail(email)) throw new AuthError(409, "That email already has an account or invitation.");
          // The public form can create students only. Client role/team fields are ignored.
          const user = insertUser({ name, email, role: "student", team: "Student", department }, credentials);
          return { user, token: issueSession(user.id) };
        });
        return json({ user: publicUser(result.user) }, 201, { "Set-Cookie": cookie(request, result.token) });
      }
      if (path === "/api/auth/login") {
        limit("login-global", 40);
        const email = emailValue(input.email);
        limit(`login:${email}`, 6);
        const user = byEmail(email);
        if (!(await passwordMatches(user, input.password)) || !user?.active) throw new AuthError(401, "Email or password is incorrect, or the account is inactive.");
        // Re-check after async hashing: an administrator could have reset/deactivated the user.
        const fresh = byId(user.id);
        if (!fresh?.active || fresh.password_hash !== user.password_hash) throw new AuthError(401, "The account changed. Please sign in again.");
        return json({ user: publicUser(fresh) }, 200, { "Set-Cookie": cookie(request, issueSession(fresh.id)) });
      }
      if (path === "/api/auth/logout") {
        const token = sessionToken(request);
        if (token) db.prepare("DELETE FROM auth_sessions WHERE token_hash=?").run(hashToken(token));
        return json({ ok: true }, 200, { "Set-Cookie": cookie(request, "", true) });
      }
      if (path === "/api/auth/change-password") {
        const user = requireUser(request);
        limit(`change:${user.id}`, 6);
        const password = passwordValue(input.newPassword);
        if (!(await passwordMatches(user, input.currentPassword))) throw new AuthError(401, "The current password is incorrect.");
        const credentials = await passwordRecord(password);
        const token = transaction(() => {
          const fresh = byId(user.id);
          if (!fresh?.active || fresh.password_hash !== user.password_hash) throw new AuthError(409, "The account changed. Sign in again before changing its password.");
          db.prepare("UPDATE auth_users SET password_salt=?,password_hash=?,updated_at=? WHERE id=?").run(credentials.salt, credentials.hash, new Date().toISOString(), user.id);
          db.prepare("DELETE FROM auth_sessions WHERE user_id=?").run(user.id);
          db.prepare("UPDATE auth_codes SET used_at=? WHERE user_id=? AND used_at IS NULL").run(Date.now(), user.id);
          return issueSession(user.id);
        });
        return json({ ok: true }, 200, { "Set-Cookie": cookie(request, token) });
      }
      if (path === "/api/auth/accept-invite") {
        limit("accept-global", 15);
        if (typeof input.code !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(input.code.trim())) throw new AuthError(400, "Enter a valid invitation or reset code.");
        const codeHash = hashToken(input.code.trim());
        const password = passwordValue(input.password);
        const initial = db.prepare("SELECT * FROM auth_codes WHERE code_hash=? AND used_at IS NULL AND expires_at>?").get(codeHash, Date.now()) as DbCode | undefined;
        if (!initial) throw new AuthError(400, "This code is invalid, expired, or already used.");
        const credentials = await passwordRecord(password);
        const result = transaction(() => {
          const code = db.prepare("SELECT * FROM auth_codes WHERE code_hash=? AND used_at IS NULL AND expires_at>?").get(codeHash, Date.now()) as DbCode | undefined;
          if (!code) throw new AuthError(400, "This code is invalid, expired, or already used.");
          const user = byId(code.user_id);
          if (!user || (code.purpose === "reset" && !user.active) || (code.purpose === "invite" && user.password_hash !== null)) throw new AuthError(400, "This code is no longer available. Contact the coordinator.");
          db.prepare("UPDATE auth_users SET password_salt=?,password_hash=?,active=1,updated_at=? WHERE id=?").run(credentials.salt, credentials.hash, new Date().toISOString(), user.id);
          db.prepare("UPDATE auth_codes SET used_at=? WHERE user_id=? AND used_at IS NULL").run(Date.now(), user.id);
          db.prepare("DELETE FROM auth_sessions WHERE user_id=?").run(user.id);
          return { user: byId(user.id)!, token: issueSession(user.id) };
        });
        return json({ user: publicUser(result.user) }, 200, { "Set-Cookie": cookie(request, result.token) });
      }
      if (path === "/api/admin/users") {
        const coordinator = requireCoordinator(request);
        limit(`admin:${coordinator.id}`, 40);
        if (input.action === "invite") {
          limit("invite-global", 25, 60 * 60 * 1000);
          const name = nameValue(input.name), email = emailValue(input.email);
          if (input.role !== "staff" && input.role !== "coordinator") throw new AuthError(400, "Invite a staff member or coordinator.");
          const role = input.role;
          const team = role === "coordinator" ? "Support Office" : input.team;
          const department = role === "coordinator" ? "ALL" : input.department;
          if (typeof team !== "string" || !TEAMS.includes(team as Team) || (role === "staff" && team === "Support Office")) throw new AuthError(400, "Choose a valid staff team.");
          const allAllowed = team === "Accounts" || team === "Administration" || role === "coordinator";
          if (typeof department !== "string" || (!(DEPARTMENTS as readonly string[]).includes(department) && !(allAllowed && department === "ALL"))) throw new AuthError(400, "Choose a valid department for this team.");
          const result = transaction(() => {
            if (byEmail(email)) throw new AuthError(409, "That email already has an account or invitation.");
            const user = insertUser({ name, email, role, team: team as Team, department });
            return { user, code: issueCode(user.id, coordinator.id, "invite") };
          });
          return json({ user: publicUser(result.user), code: result.code, expiresInHours: 24 }, 201);
        }
        if (input.action === "reset") {
          limit("reset-global", 12);
          if (typeof input.id !== "string") throw new AuthError(400, "Choose an account.");
          const target = byId(input.id);
          if (!target) throw new AuthError(404, "Account not found.");
          if (target.password_hash !== null && !target.active) throw new AuthError(400, "Reactivate the account before issuing a password reset.");
          const code = transaction(() => {
            db.prepare("DELETE FROM auth_sessions WHERE user_id=?").run(target.id);
            return issueCode(target.id, coordinator.id, target.password_hash === null ? "invite" : "reset");
          });
          return json({ code, expiresInHours: 24 });
        }
        if (input.action === "set-active") {
          if (typeof input.id !== "string" || typeof input.active !== "boolean") throw new AuthError(400, "Choose an account and its active state.");
          const id = input.id, active = input.active;
          transaction(() => {
            const target = byId(id);
            if (!target) throw new AuthError(404, "Account not found.");
            if (!active && target.id === coordinator.id) throw new AuthError(400, "You cannot deactivate your own coordinator account.");
            if (active && !target.password_hash) throw new AuthError(400, "The person must accept their invitation before activation.");
            if (!active && target.role === "coordinator" && target.active) {
              const count = Number(db.prepare("SELECT COUNT(*) AS count FROM auth_users WHERE role='coordinator' AND active=1 AND password_hash IS NOT NULL").get()!.count);
              if (count <= 1) throw new AuthError(400, "Keep at least one active coordinator.");
            }
            db.prepare("UPDATE auth_users SET active=?,updated_at=? WHERE id=?").run(active ? 1 : 0, new Date().toISOString(), id);
            if (!active) {
              db.prepare("DELETE FROM auth_sessions WHERE user_id=?").run(id);
              db.prepare("UPDATE auth_codes SET used_at=? WHERE user_id=? AND used_at IS NULL").run(Date.now(), id);
            }
          });
          return json({ ok: true });
        }
        throw new AuthError(400, "Choose a supported account action.");
      }
      throw new AuthError(404, "Account endpoint not found.");
    } catch (error) {
      if (error instanceof AuthError) return json({ error: error.message }, error.status, error.status === 429 ? { "Retry-After": "900" } : {});
      console.error("SupportDesk account request failed:", error instanceof Error ? error.message : "Unknown error");
      return json({ error: "The account request could not be completed. Please try again." }, 500);
    }
  }
  return { handle, getAccess };
}
