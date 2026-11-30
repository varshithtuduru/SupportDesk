"use client";

import { Component, Fragment, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AlertCircle, ArrowRight, Check, CheckCircle2, GraduationCap, Headphones, KeyRound, LoaderCircle, LockKeyhole, RefreshCw, ShieldCheck, X } from "lucide-react";
import { DEPARTMENTS, type Actor } from "../lib/domain";

export type AuthSession = { mode: "accounts" | "demo"; user: Actor | null };
type SessionResponse = AuthSession & { setupRequired: boolean };
type AuthView = "login" | "register" | "invite";
type GateProps = { children: (session: AuthSession, reload: () => void) => ReactNode };

async function authRequest<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(path, { cache: "no-store", signal: controller.signal, ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    let data: T & { error?: string };
    try { data = await response.json(); } catch { data = {} as T & { error?: string }; }
    if (!response.ok) {
      const error = new Error(data.error || `The request could not be completed (${response.status}). Please try again.`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("The server is taking too long to respond. Check that SupportDesk is running, then try again.");
    if (error instanceof TypeError) throw new Error("We couldn't connect to SupportDesk. Check that the server is running, then try again.");
    throw error;
  } finally { clearTimeout(timeout); }
}
function message(error: unknown) { return error instanceof Error ? error.message : "Something went wrong. Please try again."; }
function AuthError({ text }: { text: string }) { return <div className="sd-error" role="alert"><AlertCircle aria-hidden="true" /><span>{text}</span></div>; }

class StartupBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <main className="sd-loading sd-startup-error"><span className="sd-brandmark"><Headphones /></span><h1>SupportDesk</h1><h2>The workspace couldn't start.</h2><p>Reload the page to try again. Your saved requests are kept on the server.</p><button className="sd-button sd-button-primary" onClick={() => window.location.reload()}><RefreshCw />Reload SupportDesk</button></main>;
    return this.props.children;
  }
}

export default function AuthGate(props: GateProps) { return <StartupBoundary><AuthSessionGate {...props} /></StartupBoundary>; }

function AuthSessionGate({ children }: GateProps) {
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  const loadVersion = useRef(0);
  const reload = useCallback(() => {
    const version = ++loadVersion.current;
    setLoading(true); setError(""); setSession(null); setGeneration(value => value + 1);
    authRequest<SessionResponse>("/api/auth/session")
      .then(next => {
        if (loadVersion.current !== version) return;
        if (next.mode !== "accounts" || typeof next.setupRequired !== "boolean") throw new Error("The server returned an incomplete session. Restart SupportDesk and try again.");
        setSession(next);
      })
      .catch(err => {
        if (loadVersion.current !== version) return;
        if ((err as Error & { status?: number }).status === 404) setSession({ mode: "demo", user: null, setupRequired: false });
        else setError(message(err));
      })
      .finally(() => { if (loadVersion.current === version) setLoading(false); });
  }, []);
  useEffect(() => {
    reload();
    window.addEventListener("supportdesk:session-expired", reload);
    return () => { loadVersion.current += 1; window.removeEventListener("supportdesk:session-expired", reload); };
  }, [reload]);
  if (loading) return <main className="sd-loading"><span className="sd-brandmark"><Headphones /></span><h1>SupportDesk</h1><LoaderCircle className="sd-spinner" aria-hidden="true" /><p>Getting your campus workspace ready.</p></main>;
  if (!session || error) return <main className="sd-loading sd-startup-error"><span className="sd-brandmark"><Headphones /></span><h1>SupportDesk</h1><AuthError text={error || "Your session couldn't be loaded."} /><button className="sd-button sd-button-primary" onClick={reload}><RefreshCw />Try again</button></main>;
  if (session.mode === "accounts" && !session.user) return <AuthForm setupRequired={session.setupRequired} onAuthenticated={reload} />;
  return <Fragment key={generation}>{children(session, reload)}</Fragment>;
}

function AuthForm({ setupRequired, onAuthenticated }: { setupRequired: boolean; onAuthenticated: () => void }) {
  const [view, setView] = useState<AuthView>("login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = setupRequired ? "Set up your workspace" : view === "register" ? "Create your student account" : view === "invite" ? "Activate your account" : "Welcome back";
  const subtitle = setupRequired ? "Create the first coordinator account to manage your college's support desk." : view === "register" ? "Ask the right team for help and keep every update in one place." : view === "invite" ? "Use the one-time code shared by your coordinator to activate your account or reset your password." : "Sign in to see your requests, replies, and next steps.";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError("");
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") || "");
    if ((setupRequired || view !== "login") && password !== form.get("confirmPassword")) { setError("The passwords don't match. Please enter the same password twice."); return; }
    setBusy(true);
    try {
      if (setupRequired) await authRequest("/api/auth/setup", { name: form.get("name"), email: form.get("email"), password });
      else if (view === "register") await authRequest("/api/auth/register", { name: form.get("name"), email: form.get("email"), password, department: form.get("department") });
      else if (view === "invite") await authRequest("/api/auth/accept-invite", { code: String(form.get("code") || "").trim(), password });
      else await authRequest("/api/auth/login", { email: form.get("email"), password });
      onAuthenticated();
    } catch (err) { setError(message(err)); setBusy(false); }
  }
  function changeView(next: AuthView) { setView(next); setError(""); }
  return <main className="sd-auth-page">
    <div className="sd-auth-brand"><span className="sd-brandmark"><Headphones aria-hidden="true" /></span><span>SupportDesk</span><span className="sd-auth-brand-label">Campus support</span></div>
    <section className="sd-auth-layout">
      <div className="sd-auth-story">
        <span className="sd-auth-eyebrow"><GraduationCap aria-hidden="true" /> A clearer path to help</span>
        <h1>Your question.<br />The right people.<br /><span>A real resolution.</span></h1>
        <p>From payment questions to academic support, give every campus request a place to move forward.</p>
        <div className="sd-auth-steps"><div><span>01</span><div><strong>Reach the right department</strong><p>Your category connects you with the responsible team.</p></div></div><div><span>02</span><div><strong>Hear from a staff member</strong><p>Every published response is reviewed and sent by a person.</p></div></div><div><span>03</span><div><strong>Follow through to resolution</strong><p>Keep conversations, documents, and progress together.</p></div></div></div>
        <div className="sd-auth-note"><ShieldCheck aria-hidden="true" /><span>Teaching concerns are restricted to your department's designated HOD.</span></div>
      </div>
      <section className="sd-auth-card" aria-labelledby="auth-heading">
        <div className="sd-auth-card-icon">{setupRequired ? <ShieldCheck /> : view === "invite" ? <KeyRound /> : <LockKeyhole />}</div>
        <h2 id="auth-heading">{title}</h2><p className="sd-auth-subtitle">{subtitle}</p>
        {setupRequired && <div className="sd-auth-setup-note"><CheckCircle2 aria-hidden="true" /><span>You will be the workspace coordinator. Invite staff after setup.</span></div>}
        {!setupRequired && <div className="sd-auth-tabs" aria-label="Account options">{(["login", "register", "invite"] as AuthView[]).map(option => <button key={option} type="button" aria-pressed={view === option} className={view === option ? "is-active" : ""} onClick={() => changeView(option)} disabled={busy}>{option === "login" ? "Sign in" : option === "register" ? "Student sign up" : "Use a code"}</button>)}</div>}
        <form className="sd-form sd-auth-form" key={setupRequired ? "setup" : view} onSubmit={submit}>
          {error && <AuthError text={error} />}
          {(setupRequired || view === "register") && <div className="sd-field"><label htmlFor="auth-name">Full name</label><input id="auth-name" name="name" autoComplete="name" placeholder="Your full name" minLength={2} maxLength={80} required disabled={busy} /></div>}
          {view !== "invite" || setupRequired ? <div className="sd-field"><label htmlFor="auth-email">Email address</label><input id="auth-email" type="email" name="email" autoComplete="email" placeholder="you@college.edu" maxLength={254} required disabled={busy} /></div> : <div className="sd-field"><label htmlFor="auth-code">Invitation or reset code</label><input id="auth-code" name="code" autoComplete="one-time-code" placeholder="Paste the code from your coordinator" required minLength={8} maxLength={256} disabled={busy} spellCheck={false} /><small>Codes can be used once. Ask your coordinator if yours has expired.</small></div>}
          {!setupRequired && view === "register" && <div className="sd-field"><label htmlFor="auth-department">Department</label><select id="auth-department" name="department" className="sd-select" defaultValue="CSE" disabled={busy}>{DEPARTMENTS.map(department => <option key={department}>{department}</option>)}</select></div>}
          <div className="sd-field"><label htmlFor="auth-password">{view === "invite" && !setupRequired ? "New password" : "Password"}</label><input id="auth-password" name="password" type="password" autoComplete={setupRequired || view !== "login" ? "new-password" : "current-password"} required minLength={setupRequired || view !== "login" ? 10 : 1} maxLength={128} disabled={busy} />{(setupRequired || view !== "login") && <small>Use at least 10 characters. A longer, unique passphrase works well.</small>}</div>
          {(setupRequired || view !== "login") && <div className="sd-field"><label htmlFor="auth-confirm-password">Confirm password</label><input id="auth-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={128} disabled={busy} /></div>}
          <button type="submit" className="sd-button sd-button-primary sd-auth-submit" disabled={busy}>{busy ? <LoaderCircle className="sd-spinner" /> : setupRequired || view === "register" ? <Check /> : <ArrowRight />}{busy ? "Please wait…" : setupRequired ? "Create workspace" : view === "register" ? "Create student account" : view === "invite" ? "Activate & sign in" : "Sign in"}</button>
        </form>
        {!setupRequired && view === "login" && <p className="sd-auth-footnote">Forgot your password? Ask your coordinator for a reset code, then choose <button type="button" onClick={() => changeView("invite")} disabled={busy}>Use a code</button>.</p>}
        {!setupRequired && view === "register" && <p className="sd-auth-footnote">Staff accounts are created by invitation. Already have a code? <button type="button" onClick={() => changeView("invite")} disabled={busy}>Activate your account</button>.</p>}
      </section>
    </section>
    <footer className="sd-auth-footer">SupportDesk · Requests handled by people, with a clear record.</footer>
  </main>;
}

export function AccountSettings({ onClose, onChanged }: { onClose: () => void; onChanged?: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  useEffect(() => { const node = dialog.current; const originalOverflow = document.body.style.overflow; document.body.style.overflow = "hidden"; node?.showModal(); return () => { document.body.style.overflow = originalOverflow; if (node?.open) node.close(); }; }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError("");
    const formNode = event.currentTarget;
    const form = new FormData(formNode);
    if (form.get("newPassword") !== form.get("confirmPassword")) { setError("The new passwords don't match. Please enter the same password twice."); return; }
    setBusy(true);
    try { await authRequest("/api/auth/change-password", { currentPassword: form.get("currentPassword"), newPassword: form.get("newPassword") }); formNode.reset(); setSuccess(true); onChanged?.(); }
    catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="sd-dialog sd-account-dialog" aria-labelledby="account-settings-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="sd-dialog-heading"><div><h2 id="account-settings-title">Account security</h2><p>Update the password you use to sign in.</p></div><button className="sd-icon-button" aria-label="Close account settings" onClick={onClose} disabled={busy}><X /></button></div>
    {success ? <><div className="sd-dialog-body sd-auth-success" role="status"><CheckCircle2 /><h3>Password updated</h3><p>Use your new password the next time you sign in.</p></div><div className="sd-dialog-footer"><button className="sd-button sd-button-primary" onClick={onClose}>Done</button></div></> : <form onSubmit={submit}><div className="sd-dialog-body sd-form">{error && <AuthError text={error} />}<div className="sd-field"><label htmlFor="account-current-password">Current password</label><input id="account-current-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} disabled={busy} /></div><div className="sd-field"><label htmlFor="account-new-password">New password</label><input id="account-new-password" name="newPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={128} disabled={busy} /><small>Use at least 10 characters and choose a unique password.</small></div><div className="sd-field"><label htmlFor="account-confirm-password">Confirm new password</label><input id="account-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={128} disabled={busy} /></div></div><div className="sd-dialog-footer"><button className="sd-button" type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="sd-button sd-button-primary" type="submit" disabled={busy}>{busy ? <LoaderCircle className="sd-spinner" /> : <ShieldCheck />}{busy ? "Updating…" : "Update password"}</button></div></form>}
  </dialog>;
}
