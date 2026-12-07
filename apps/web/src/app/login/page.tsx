"use client";
import { usePointerTranslations } from "@/lib/i18n";

import { useState } from "react";
import { focusOnFinePointer } from "@/lib/focus";
import Link from "next/link";
import { api, ApiError, runtimePath } from "@/lib/api";
import { useAuth, type User } from "@/lib/store";
import { AuthAvailabilityGate } from "@/components/AuthAvailabilityGate";
import { Icon } from "@/components/ui";

export default function LoginPage() {
  const translateInterface = usePointerTranslations();

  const setAuth = useAuth((s) => s.setAuth);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api.post<{ token: string; user: User }>("/api/auth/login", { email, password });
      setAuth(res.token, res.user);
      window.location.replace(runtimePath("/dashboard"));
    } catch (err) {
      setError(translateInterface("Login failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-brand"><span className="avatar" aria-hidden="true">P</span><strong>Pointer</strong><small>{translateInterface("AI gateway")}</small></div>
      <AuthAvailabilityGate>
        <form className="auth-card" onSubmit={submit}>
          <div className="auth-intro">
            <h1>{translateInterface("Sign in")}</h1>
            <p className="muted">{translateInterface("Pointer control surface")}</p>
          </div>
          <div className="field">
            <label htmlFor="login-email">{translateInterface("Email")}</label>
            <input id="login-email" ref={focusOnFinePointer} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="login-password">{translateInterface("Password")}</label>
            <input id="login-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
          <button className="btn-primary" type="submit" disabled={busy}>
            {busy ? translateInterface("Signing in…") : translateInterface("Sign in")}
          </button>
          <p className="auth-switch">
            {translateInterface("No account?")}{" "}<Link href="/register">{translateInterface("Create one")}</Link>
          </p>
        </form>
      </AuthAvailabilityGate>
    </div>
  );
}
