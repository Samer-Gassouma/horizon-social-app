import React, { useState, useRef, useEffect } from 'react'
import Logo from './Logo'
import { ROLES, rolesForEmail, DOMAIN_HELP, setOpenDomains } from '../lib/util'
import { get } from '../api'

function Auth({ onSignIn, onSignUp }) {
  const [mode, setMode] = useState("in");
  const [conf, setConf] = useState({ demoMode: false, openDomains: [] }); // public server settings
  useEffect(() => {
    get('/config').then((c) => { setOpenDomains(c.openDomains); setConf(c); }).catch(() => {});
  }, []);
  const help = DOMAIN_HELP + (conf.openDomains.length ? " Demo server: any @" + conf.openDomains[0] + " address also works, and you pick the role." : "");
  const [f, setF] = useState({ name: "", email: "", password: "", role: "student", detail: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const allowed = rolesForEmail(f.email); // roles this e-mail may take (null = unknown domain)
  const role = allowed ? (allowed.includes(f.role) ? f.role : allowed[0]) : null;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const errRef = useRef(null);
  useEffect(() => {
    if (err && errRef.current) errRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [err]);
  const submit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (busy) return;
    if (mode === "up" && !allowed) return setErr(help);
    if (mode === "up" && !f.name.trim()) return setErr("Enter your full name.");
    if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) return setErr("Enter a valid email address.");
    if (mode === "in" && !f.password) return setErr("Enter your password.");
    if (mode === "up" && f.password.length < 8) return setErr("Password must be at least 8 characters.");
    if (mode === "up" && !f.detail.trim()) return setErr(ROLES[role].field + " is required.");
    setBusy(true); setErr("");
    try { setErr((await (mode === "in" ? onSignIn(f) : onSignUp({ ...f, role }))) || ""); }
    finally { setBusy(false); }
  };
  const enter = (e) => { if (e.key === "Enter") submit(e); };
  const go = (m) => { setMode(m); setErr(""); };
  return (
    <>
      <div className="auth-top">
        <Logo h={56} />
        <div className="auth-btns">
          <button className={"btn-line" + (mode === "in" ? " on" : "")} onClick={() => go("in")}>Sign in</button>
          <button className="new" onClick={() => go("up")}>Sign up</button>
        </div>
      </div>
      <div className="auth">
        <div className="hero">
          <h1>Your campus, connected.</h1>
          <p>Follow students, teachers and staff, share what you are working on, and see their updates as they happen.</p>
        </div>
        <form className="auth-card" onSubmit={submit} noValidate>
          <div className="mode">
            <button type="button" className={mode === "in" ? "on" : ""} onClick={() => go("in")}>Sign in</button>
            <button type="button" className={mode === "up" ? "on" : ""} onClick={() => go("up")}>Sign up</button>
          </div>
          <h2>{mode === "in" ? "Welcome back" : "Create your profile"}</h2>
          <p className="muted small" style={{ marginBottom: 12 }}>{mode === "in" ? "Use your Horizon account." + (conf.demoMode ? " Demo server: demo@horizon.edu / horizon123." : "") : "Tell us who you are on campus."}</p>
          {mode === "up" && (
            <>
              <label className="fld">Horizon e-mail<input id="f-email" className="inp" type="email" value={f.email} onChange={set("email")} onKeyDown={enter} /></label>
              {!f.email.includes("@") ? <p className="muted small">{help}</p>
                : !allowed ? <p className="err">{help}</p>
                : allowed.length === 1 ? <p className="small">You will join as a <b>{ROLES[role].label}</b>.</p>
                : (
                  <div className="seg">
                    {allowed.map((k) => (
                      <button type="button" key={k} className={role === k ? "on" : ""} onClick={() => setF({ ...f, role: k, detail: "" })}>{ROLES[k].label}</button>
                    ))}
                  </div>
                )}
              <label className="fld">Full name<input id="f-name" className="inp" value={f.name} onChange={set("name")} onKeyDown={enter} /></label>
            </>
          )}
          {mode === "in" && <label className="fld">Email<input id="f-email" className="inp" type="email" value={f.email} onChange={set("email")} onKeyDown={enter} /></label>}
          <label className="fld">Password{mode === "up" && <small className="muted"> (8 characters min.)</small>}<input id="f-pass" className="inp" type="password" value={f.password} onChange={set("password")} onKeyDown={enter} /></label>
          {mode === "up" && role && (
            <label className="fld">{ROLES[role].field}<input id="f-detail" className="inp" value={f.detail} onChange={set("detail")} onKeyDown={enter} /></label>
          )}
          {err && <div className="err" role="alert" ref={errRef}>{err}</div>}
          <button type="button" className="new wide" disabled={busy} onClick={submit}>{busy ? "Please wait..." : mode === "in" ? "Sign in" : "Create account"}</button>
          <div className="switch">
            {mode === "in" ? "New here? " : "Already registered? "}
            <button type="button" onClick={() => go(mode === "in" ? "up" : "in")}>
              {mode === "in" ? "Create an account" : "Sign in"}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}

/* ---------- Posts ---------- */

export default Auth
