import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { ActionDialog, Alert, Field, Spinner } from "./components/ui";
import { Wordmark } from "./components/Wordmark";
import { ThemeToggle } from "./theme";
import { ApiError, api, errorMessage, setCsrfToken, type Session, type SessionUser } from "./api";

function AuthFrame({ children, onSubmit }: { children: ReactNode; onSubmit: (e: FormEvent) => void }) {
  return (
    <main className="auth">
      <div className="auth-top"><ThemeToggle /></div>
      <form className="auth-card" onSubmit={onSubmit} noValidate>
        <div className="brand"><Wordmark caret /></div>
        {children}
      </form>
    </main>
  );
}

function signInHint(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) return "Wait a few minutes, then try again.";
  if (err instanceof ApiError && err.status === 401) return "Check your username and password. If you cannot sign in, ask an Admin to reset your password.";
  if (err instanceof ApiError && err.status === 0) return "";
  return "Try again. If it keeps failing, ask an Admin.";
}

export function LoginScreen({ notice, onSignedIn }: { notice: string | null; onSignedIn: (s: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; hint: string } | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const s = await api<Session>("POST", "/api/auth/login", { username: username.trim(), password }, { keepOn401: true });
      setCsrfToken(s.csrfToken);
      onSignedIn(s);
    } catch (err) {
      setError({ message: errorMessage(err), hint: signInHint(err) });
      setPassword(""); setBusy(false);
      passwordRef.current?.focus();
    }
  }
  return (
    <AuthFrame onSubmit={submit}>
        <h1>Sign in</h1>
        {notice && !error && <Alert tone="info">{notice}</Alert>}
        {error && <Alert>{error.message}{error.hint && <> {error.hint}</>}</Alert>}
        <Field label="Username">{(id) => <input id={id} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required data-testid="login-username" />}</Field>
        <Field label="Password">{(id) => <input id={id} ref={passwordRef} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required data-testid="login-password" />}</Field>
        <button className="btn btn-primary btn-block" type="submit" disabled={busy || !username || !password} data-testid="login-submit">{busy && <Spinner />} Sign in</button>
    </AuthFrame>
  );
}

function PasswordFields({ current, next, setCurrent, setNext, confirm, setConfirm, minLength }: {
  minLength: number; current: string; next: string; confirm: string; setCurrent: (s: string) => void; setNext: (s: string) => void; setConfirm: (s: string) => void;
}) {
  return (
    <>
      <Field label="Current password">{(id) => <input id={id} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required data-testid="new-password-current" />}</Field>
      <Field label="New password" hint={`At least ${minLength} characters and different from the current password.`}>{(id) => <input id={id} type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required data-testid="new-password-next" />}</Field>
      <Field label="Confirm new password">{(id) => <input id={id} type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />}</Field>
    </>
  );
}

function validate(next: string, confirm: string, minLength: number): string | null {
  if (next.length < minLength) return `Use at least ${minLength} characters for the new password.`;
  if (next !== confirm) return "The new passwords do not match.";
  return null;
}

export function ForcedPasswordChange({ user, minLength, onChanged, onSignOut }: { user: SessionUser; minLength: number; onChanged: () => void; onSignOut: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const v = validate(next, confirm, minLength);
    if (v) { setError(v); return; }
    setBusy(true); setError(null);
    try { await api("POST", "/api/auth/password", { currentPassword: current, newPassword: next }); onChanged(); }
    catch (err) { setError(errorMessage(err)); setBusy(false); }
  }
  return (
    <AuthFrame onSubmit={submit}>
        <h1>Change your password</h1>
        <p className="muted">Signed in as {user.username}. You must choose a new password before continuing.</p>
        {error && <Alert>{error}</Alert>}
        <PasswordFields {...{ current, next, confirm, setCurrent, setNext, setConfirm, minLength }} />
        <button className="btn btn-primary btn-block" type="submit" disabled={busy || !current || !next} data-testid="new-password-submit">{busy && <Spinner />} Change password</button>
        <button className="btn btn-quiet btn-block" type="button" onClick={onSignOut}>Sign out</button>
    </AuthFrame>
  );
}

export function ChangePasswordDialog({ onClose, minLength }: { onClose: () => void; minLength: number }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);
  return (
    <ActionDialog title="Change password" submitLabel="Change password" onClose={() => onClose()} disabled={!current || !next || done}
      run={async () => {
        const v = validate(next, confirm, minLength);
        if (v) throw new Error(v);
        await api("POST", "/api/auth/password", { currentPassword: current, newPassword: next });
        setDone(true);
      }}>
      <PasswordFields {...{ current, next, confirm, setCurrent, setNext, setConfirm, minLength }} />
    </ActionDialog>
  );
}
