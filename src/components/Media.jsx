import React from 'react'
import Icon from './Icon'
import { lbRef } from './Lightbox'

const Media = ({ m }) => (
  <div className={"pmedia" + (m.ratio === "4/5" ? " tall" : "")} style={{ aspectRatio: m.ratio || "5/4" }}>
    {m.type === "image" ? <img src={m.src} alt="Post" loading="lazy" onClick={() => lbRef.open(m)} /> : <video src={m.src} poster={m.poster} preload="metadata" controls playsInline loop />}
    <button className="expand" onClick={() => lbRef.open(m)} aria-label="Open full size"><Icon n="expand" s={16} /></button>
  </div>
);

export default Media
