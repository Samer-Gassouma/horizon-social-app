import React, { useEffect, useState } from 'react'
import Logo from './Logo'
import { post, get } from '../api'

// Shown after sign-up until the school e-mail is confirmed (the link in the e-mail opens /?verify=...).
// In demo mode (DEMO_MODE=1 on the server) no e-mail is sent: the "Confirm my e-mail" button confirms the account directly.
function VerifyEmail({ me, onVerified, onSignOut, notify }) {
  const [busy, setBusy] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  useEffect(() => { get('/config').then((c) => setDemoMode(!!c.demoMode)).catch(() => {}); }, []);
  const resend = async () => {
    setBusy(true);
    try {
      const r = await post('/auth/verify/resend');
      if (r && r.demoVerifyLink) { notify("Demo mode: click Confirm my e-mail to continue."); }
      else notify("A new link was sent to " + me.email);
    }
    catch (e) { notify(e.message); }
    finally { setBusy(false); }
  };
  const check = async () => {
    setBusy(true);
    try {
      if (demoMode) { // demo mode: confirm the signed-in account right away, no link needed
        const r = await post('/auth/verify/demo-confirm');
        return onVerified(r.user);
      }
      const u = await get('/auth/me');
      if (u.verified) onVerified(u); else notify("Not confirmed yet: open the link in the e-mail.");
    } catch (e) { notify(e.message); }
    finally { setBusy(false); }
  };
  return (
    <>
      <div className="auth-top"><Logo h={56} /></div>
      <div className="auth">
        <div className="hero">
          <h1>One last step.</h1>
          <p>Horizon is only for the Horizon community. Confirm your school e-mail to get your role and the Verified badge.</p>
        </div>
        <div className="auth-card">
          <h2>Check your inbox</h2>
          <p className="muted small" style={{ marginBottom: 12 }}>We sent a confirmation link to <b>{me.email}</b>. It works for 24 hours.</p>
          <button type="button" className="new wide" id="demo-verify" disabled={busy} onClick={check}>{busy ? "Please wait..." : demoMode ? "Confirm my e-mail" : "I confirmed my e-mail"}</button>
          <div className="switch">
            Nothing received? <button type="button" disabled={busy} onClick={resend}>Send a new link</button>
          </div>
          <div className="switch">
            <button type="button" onClick={onSignOut}>Sign out</button>
          </div>
        </div>
      </div>
    </>
  );
}

export default VerifyEmail
