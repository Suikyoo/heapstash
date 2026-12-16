import { useCallback, useEffect, useState } from "react";
import { api, setCsrfToken, setUnauthorizedHandler, type Session } from "./api";
import { ForcedPasswordChange, LoginScreen } from "./Auth";
import { Shell } from "./Shell";
import { Spinner } from "./components/ui";

type State = { phase: "loading" } | { phase: "out"; notice: string | null } | { phase: "in"; session: Session };

export function App() {
  const [state, setState] = useState<State>({ phase: "loading" });

  const signedOut = useCallback((notice: string | null) => {
    setCsrfToken("");
    window.location.hash = "";
    setState({ phase: "out", notice });
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setState((s) => (s.phase === "in" ? { phase: "out", notice: "Your session expired. Sign in again to continue." } : s)));
    api<Session>("GET", "/api/auth/session", undefined, { keepOn401: true })
      .then((s) => { setCsrfToken(s.csrfToken); setState({ phase: "in", session: s }); })
      .catch(() => setState({ phase: "out", notice: null }));
    return () => setUnauthorizedHandler(null);
  }, []);

  async function signOut() {
    try { await api("POST", "/api/auth/logout"); } catch { /* ignore */ }
    signedOut(null);
  }

  if (state.phase === "loading") return <div className="splash"><Spinner label="Loading Heapstash" /></div>;
  if (state.phase === "out") return <LoginScreen notice={state.notice} onSignedIn={(session) => setState({ phase: "in", session })} />;
  const { user } = state.session;
  if (user.mustChangePassword) {
    return <ForcedPasswordChange user={user} minLength={state.session.minPasswordLength} onSignOut={signOut}
      onChanged={() => setState({ phase: "in", session: { ...state.session, user: { ...user, mustChangePassword: false } } })} />;
  }
  return <Shell user={user} minPasswordLength={state.session.minPasswordLength} onSignOut={signOut} />;
}
