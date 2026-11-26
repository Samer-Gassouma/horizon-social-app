import React, { useEffect } from 'react'
import Icon from './Icon'

export const lbRef = { open: () => {} }

function Lightbox({ m, onClose }) {
  useEffect(() => {
    const k = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, []);
  return (
    <div className="lb" role="dialog" aria-modal="true" aria-label="Full size media" onClick={onClose}>
      <button className="lb-x" onClick={onClose} aria-label="Close"><Icon n="close" s={20} /></button>
      <div className="lb-body" onClick={(e) => e.stopPropagation()}>
        {m.type === "image" ? <img src={m.src} alt="Post" /> : <video src={m.src} poster={m.poster} controls autoPlay playsInline loop />}
      </div>
    </div>
  );
}

export default Lightbox
