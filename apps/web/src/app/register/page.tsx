"use client";
import { usePointerTranslations } from "@/lib/i18n";

import { useState } from "react";
import { focusOnFinePointer } from "@/lib/focus";
import Link from "next/link";
import { api, ApiError, runtimePath } from "@/lib/api";
import { useAuth, type User } from "@/lib/store";
import { AuthAvailabilityGate } from "@/components/AuthAvailabilityGate";
import { Icon } from "@/components/ui";

export default function RegisterPage() {
  const translateInterface = usePointerTranslations();

  const setAuth = useAuth((s) => s.setAuth);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api.post<{ token: string; user: User }>("/api/auth/register", { name, email, password });
      setAuth(res.token, res.user);
      window.location.replace(runtimePath("/dashboard"));
    } catch (err) {
      setError(translateInterface("Registration failed"));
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
            <h1>{translateInterface("Create account")}</h1>
            <p className="muted">{translateInterface("The first account becomes the admin.")}</p>
          </div>
          <div className="field">
            <label htmlFor="register-name">{translateInterface("Name")}</label>
            <input id="register-name" ref={focusOnFinePointer} value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="register-email">{translateInterface("Email")}</label>
            <input id="register-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="register-password">{translateInterface("Password")}</label>
            <input id="register-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} aria-describedby="register-password-help" />
            <span className="help" id="register-password-help">{translateInterface("At least 8 characters.")}</span>
          </div>
          {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
          <button className="btn-primary" type="submit" disabled={busy}>
            {busy ? translateInterface("Creating…") : translateInterface("Create account")}
          </button>
          <p className="auth-switch">
            {translateInterface("Already have an account?")}{" "}<Link href="/login">{translateInterface("Sign in")}</Link>
          </p>
        </form>
      </AuthAvailabilityGate>
    </div>
  );
}
