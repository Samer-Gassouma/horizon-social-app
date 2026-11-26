import React from 'react'
import { ROLES } from '../lib/util'

const Role = ({ r }) => <span className="rb" style={{ background: ROLES[r].color, color: ROLES[r].text, border: "1px solid rgba(43,123,240,.25)" }}>{ROLES[r].label}</span>;

export default Role
