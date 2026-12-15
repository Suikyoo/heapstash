import { useState, type FormEvent } from "react";
import { HardDrive } from "lucide-react";
import { ActionDialog, Alert, Field, Spinner } from "./components/ui";
import { api, errorMessage, setCsrfToken, type Session, type SessionUser } from "./api";

export function LoginScreen({ notice, onSignedIn }: { notice: string | null; onSignedIn: (s: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const s = await api<Session>("POST", "/api/auth/login", { username: username.trim(), password }, { keepOn401: true });
      setCsrfToken(s.csrfToken);
      onSignedIn(s);
    } catch (err) { setError(errorMessage(err)); setBusy(false); }
  }
  return (
    <main className="auth">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand"><HardDrive size={22} aria-hidden /> Heapstash</div>
        <h1>Sign in</h1>
        {notice && !error && <Alert tone="info">{notice}</Alert>}
        {error && <Alert>{error}</Alert>}
        <Field label="Username">{(id) => <input id={id} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required data-testid="login-username" />}</Field>
        <Field label="Password">{(id) => <input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required data-testid="login-password" />}</Field>
        <button className="btn btn-primary btn-block" type="submit" disabled={busy || !username || !password} data-testid="login-submit">{busy && <Spinner />} Sign in</button>
      </form>
    </main>
  );
}

function PasswordFields({ current, next, setCurrent, setNext, confirm, setConfirm }: {
  current: string; next: string; confirm: string; setCurrent: (s: string) => void; setNext: (s: string) => void; setConfirm: (s: string) => void;
}) {
  return (
    <>
      <Field label="Current password">{(id) => <input id={id} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required data-testid="new-password-current" />}</Field>
      <Field label="New password" hint="At least 12 characters.">{(id) => <input id={id} type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={12} required data-testid="new-password-next" />}</Field>
      <Field label="Confirm new password">{(id) => <input id={id} type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />}</Field>
    </>
  );
}

function validate(next: string, confirm: string): string | null {
  if (next.length < 12) return "Use at least 12 characters for the new password.";
  if (next !== confirm) return "The new passwords do not match.";
  return null;
}

export function ForcedPasswordChange({ user, onChanged, onSignOut }: { user: SessionUser; onChanged: () => void; onSignOut: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const v = validate(next, confirm);
    if (v) { setError(v); return; }
    setBusy(true); setError(null);
    try { await api("POST", "/api/auth/password", { currentPassword: current, newPassword: next }); onChanged(); }
    catch (err) { setError(errorMessage(err)); setBusy(false); }
  }
  return (
    <main className="auth">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand"><HardDrive size={22} aria-hidden /> Heapstash</div>
        <h1>Change your password</h1>
        <p className="muted">Signed in as {user.username}. You must choose a new password before continuing.</p>
        {error && <Alert>{error}</Alert>}
        <PasswordFields {...{ current, next, confirm, setCurrent, setNext, setConfirm }} />
        <button className="btn btn-primary btn-block" type="submit" disabled={busy || !current || !next} data-testid="new-password-submit">{busy && <Spinner />} Change password</button>
        <button className="btn btn-quiet btn-block" type="button" onClick={onSignOut}>Sign out</button>
      </form>
    </main>
  );
}

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);
  return (
    <ActionDialog title="Change password" submitLabel="Change password" onClose={() => onClose()} disabled={!current || !next || done}
      run={async () => {
        const v = validate(next, confirm);
        if (v) throw new Error(v);
        await api("POST", "/api/auth/password", { currentPassword: current, newPassword: next });
        setDone(true);
      }}>
      <PasswordFields {...{ current, next, confirm, setCurrent, setNext, setConfirm }} />
    </ActionDialog>
  );
}
