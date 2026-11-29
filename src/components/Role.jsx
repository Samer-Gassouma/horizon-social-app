import React from 'react'
import { ROLES } from '../lib/util'

// Role badge + "Verified" badge (confirmed school e-mail).
const Role = ({ r, v }) => {
  const role = ROLES[r] || ROLES.pending;
  return (
    <>
      <span className="rb" style={{ background: role.color, color: role.text, border: "1px solid rgba(43,123,240,.25)" }}>{role.label}</span>
      {v && <span className="rb vb" title="Confirmed Horizon school e-mail">✓ Verified</span>}
    </>
  );
};

export default Role
