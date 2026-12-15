import React, { useState } from 'react'
import Avatar from './Avatar'
import { timeAgo } from '../lib/util'
import Icon from './Icon'
import Role from './Role'
import Media from './Media'

function PostCard({ p, byId, meId, act, fresh, onUser, canMod = false }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState("");
  const [mode, setMode] = useState("view"); // view | edit | del
  const [et, setEt] = useState("");
  const [rm, setRm] = useState(false);
  const [menu, setMenu] = useState(false);
  const mineP = p.authorId === meId;
  const a = byId(p.authorId);
  const orig = p.original || null;
  const oa = orig && byId(orig.authorId);
  const inSpace = !!p.space;
  const liked = p.likes.includes(meId);
  const shares = p.shares || 0;
  const send = () => { if (d.trim()) { act.comment(p.id, d.trim()); setD(""); } };
  return (
    <article className={"post" + (fresh ? " fresh" : "") + (p.announcement ? " announcement" : "")}>
      {p.announcement && <div className="ann-tag">📢 Campus announcement</div>}
      <header className="post-head">
        <button className="avbtn" onClick={() => onUser && onUser(a.id)} aria-label={"View " + a.name + "'s profile"}><Avatar u={a} /></button>
        <div>
          <div className="post-user"><button className="uname" onClick={() => onUser && onUser(a.id)}>{a.name}</button><Role r={a.role} v={a.verified} /></div>
          <div className="muted small">{timeAgo(p.at)}{orig ? " • shared a post" : ""}{p.edited ? " • edited" : ""}</div>
        </div>
        {(mineP || canMod) && mode === "view" && (
          <div className="pmenu">
            <button className="dots" aria-label="Post options" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon n="more" s={18} /></button>
            {menu && (
              <>
                <div className="menu-back" onClick={() => setMenu(false)} />
                <ul className="menu" role="menu">
                  {mineP && <li>
                    <button role="menuitem" onClick={() => { setMenu(false); setEt(p.text); setRm(false); setMode("edit"); }}>
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                      Edit
                    </button>
                  </li>}
                  <li>
                    <button role="menuitem" className="danger" onClick={() => { setMenu(false); setMode("del"); }}>
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v6M14 11v6" /></svg>
                      Delete
                    </button>
                  </li>
                </ul>
              </>
            )}
          </div>
        )}
      </header>
      {mode === "del" && (
        <div className="confirm">
          <span>Delete this post for good?</span>
          <button className="solid" onClick={() => act.del(p.id)}>Yes, delete</button>
          <button onClick={() => setMode("view")}>Cancel</button>
        </div>
      )}
      {mode === "edit" ? (
        <div className="editbox">
          <textarea className="inp" maxLength={500} value={et} onChange={(e) => setEt(e.target.value)} />
          <div className="edit-foot">
            {p.media ? (
              <label className="chk"><input type="checkbox" checked={rm} onChange={(e) => setRm(e.target.checked)} /> Remove {p.media.type === "video" ? "video" : "photo"}</label>
            ) : <span />}
            <span>
              <button className="mini" disabled={!et.trim() && (!p.media || rm) && !p.sharedFrom} onClick={() => { act.edit(p.id, et.trim(), rm); setMode("view"); }}>Save</button>
              <button className="mini on" onClick={() => setMode("view")}>Cancel</button>
            </span>
          </div>
        </div>
      ) : (
        p.text && <p className="post-text">{p.text}</p>
      )}
      {p.media && !(mode === "edit" && rm) && <Media m={p.media} />}
      {p.sharedFrom && !orig && <div className="shared gone">The original post was deleted.</div>}
      {orig && (
        <div className="shared">
          <div className="post-user">{oa.name}<Role r={oa.role} v={oa.verified} /></div>
          <p className="post-text" style={{ margin: "8px 0 0" }}>{orig.text}</p>
          {orig.media && <div style={{ marginTop: 10 }}><Media m={orig.media} /></div>}
        </div>
      )}
      <footer className="post-foot">
        <button className={"act" + (liked ? " on" : "")} onClick={() => act.like(p.id)}><Icon n="like" s={17} /> {p.likes.length}</button>
        <button className="act" onClick={() => setOpen(!open)}><Icon n="message" s={17} /> {p.comments.length}</button>
        {!inSpace && <button className="act" onClick={() => act.share(p.sharedFrom || p.id)}><Icon n="share" s={17} /> {shares}</button>}
      </footer>
      {open && (
        <div className="comments">
          {p.comments.map((c) => (
            <div className="cm" key={c.id}>
              <Avatar u={byId(c.authorId)} size={30} />
              <div style={{ flex: 1 }}><b>{byId(c.authorId).name}</b> <span className="muted small">{timeAgo(c.at)}</span><div>{c.text}</div></div>
              {(c.authorId === meId || mineP) && <button className="mini" aria-label="Delete comment" onClick={() => act.delComment(p.id, c.id)}><Icon n="close" s={12} /></button>}
            </div>
          ))}
          <div className="cm-in">
            <input className="inp" maxLength={1000} placeholder="Write a comment..." value={d} onChange={(e) => setD(e.target.value)} onKeyDown={(e) => e.key === "Enter" && send()} />
            <button className="send" onClick={send} aria-label="Send"><Icon n="send" s={16} /></button>
          </div>
        </div>
      )}
    </article>
  );
}

/* ---------- App ---------- */

export default PostCard
