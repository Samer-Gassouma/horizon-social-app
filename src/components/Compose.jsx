import React, { useState, useRef } from 'react'
import { pickMedia } from '../lib/util'
import Avatar from './Avatar'
import Icon from './Icon'

const ANNOUNCERS = ['teacher', 'staff', 'admin'];

function Compose({ me, onPost, notify, allowAnnounce = false }) {
  const [t, setT] = useState("");
  const [announce, setAnnounce] = useState(false);
  const canAnnounce = allowAnnounce && ANNOUNCERS.includes(me.role);
  const [media, setMedia] = useState(null);
  const fileRef = useRef(null);
  const pick = async (e) => {
    const file = e.target.files[0];
    const r = await pickMedia(file);
    e.target.value = "";
    if (!r) return;
    if (r.error) return notify(r.error);
    setMedia(r);
  };
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy || (!t.trim() && !media)) return;
    setBusy(true);
    try {
      const ok = await onPost(t.trim(), media, canAnnounce && announce);
      if (ok !== false) { setT(""); setMedia(null); setAnnounce(false); }
    } finally { setBusy(false); }
  };
  return (
    <div className="compose">
      <Avatar u={me} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <textarea id="compose-text" value={t} maxLength={500} onChange={(e) => setT(e.target.value)} placeholder={"What's on your mind, " + me.name.split(" ")[0] + "?"} />
        {media && (
          <div className="prev">
            {media.type === "image" ? <img src={media.src} alt="" /> : <video src={media.src} muted playsInline controls />}
            <button type="button" className="x" onClick={() => setMedia(null)} aria-label="Remove"><Icon n="close" s={14} /></button>
          </div>
        )}
        <div className="compose-foot">
          <span>
            {(
              <>
                <button type="button" className="mini" onClick={() => fileRef.current.click()}><Icon n="image" s={15} /> Photo / Reel</button>
                <input ref={fileRef} type="file" accept="image/*,video/*" hidden onChange={pick} />
              </>
            )}
            {canAnnounce && (
              <label className={"mini announce-toggle" + (announce ? " on" : "")} title="Visible in everyone's feed">
                <input type="checkbox" checked={announce} onChange={(e) => setAnnounce(e.target.checked)} /> 📢 Announcement
              </label>
            )}
            <small className="muted">{t.length}/500</small>
          </span>
          <button className="new" disabled={busy || (!t.trim() && !media)} onClick={go}>{busy ? "Posting..." : "Post"}</button>
        </div>
      </div>
    </div>
  );
}

export default Compose
