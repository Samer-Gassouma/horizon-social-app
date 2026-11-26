import React from 'react'
import { COLORS } from '../lib/util'

function Avatar({ u, size = 44 }) {
  const ini = u.name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <div className="avatar" style={{ width: size, height: size, background: COLORS[u.id % COLORS.length], fontSize: size * 0.38 }}>
      {u.photo ? <img src={u.photo} alt={u.name} /> : ini}
    </div>
  );
}

export default Avatar
