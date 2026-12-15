// Shared constants and small helpers (no demo data: everything real comes from the API).

export const ROLES = {
  student: { label: "Student", field: "Major", color: "#2b7bf0", text: "#ffffff" },
  staff: { label: "Staff", field: "Role in administration", color: "#eef2fb", text: "#43527d" },
  teacher: { label: "Teacher", field: "Speciality", color: "#dbe8ff", text: "#1d62d1" },
  admin: { label: "Admin", field: "Role in administration", color: "#1d2b4f", text: "#ffffff" },
  pending: { label: "Pending", field: "Detail", color: "#f1f3f8", text: "#7a849e" }, // e-mail not confirmed yet
};
export const COLORS = ["#e8a48c", "#2b7a8c", "#7a4a3a", "#b57a5a", "#5a7ab5", "#8a9a4a"];
export const M = 60000;

export const timeAgo = (t) => {
  const m = Math.floor((Date.now() - t) / M);
  if (m < 1) return "just now";
  if (m < 60) return m + "m ago";
  if (m < 1440) return Math.floor(m / 60) + "h ago";
  return Math.floor(m / 1440) + "d ago";
};

const readAsDataURL = (file) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error("Could not read this file."));
    r.readAsDataURL(file);
  });

const loadImage = (src) =>
  new Promise((res) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => res(null);
    im.src = src;
  });

/** Downscale an image file to a JPEG data URL (used for profile photos). */
export async function readImage(file, max) {
  const im = await loadImage(await readAsDataURL(file));
  if (!im) return null;
  const k = Math.min(1, max / Math.max(im.width, im.height));
  const c = document.createElement("canvas");
  c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
  c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85);
}

/** Crop an image file to 4:5 (portrait) or 5:4 (landscape) for posts. */
export async function cropImage(file) {
  const im = await loadImage(await readAsDataURL(file));
  if (!im) return null;
  const tall = im.height > im.width;
  const tw = tall ? 1080 : 1350, th = tall ? 1350 : 1080;
  const k = Math.max(tw / im.width, th / im.height);
  const c = document.createElement("canvas");
  c.width = tw; c.height = th;
  c.getContext("2d").drawImage(im, (tw - im.width * k) / 2, (th - im.height * k) / 2, im.width * k, im.height * k);
  return { src: c.toDataURL("image/jpeg", 0.85), ratio: tall ? "4/5" : "5/4" };
}

/** Read the video's size and grab a poster frame (best effort). */
const probeVideo = (url) =>
  new Promise((res) => {
    const v = document.createElement("video");
    v.preload = "metadata"; v.muted = true; v.playsInline = true;
    let done = false;
    const finish = (r) => { if (!done) { done = true; res(r); } };
    v.onloadedmetadata = () => {
      const ratio = v.videoHeight > v.videoWidth ? "4/5" : "5/4";
      v.onseeked = () => {
        try {
          const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
          const c = document.createElement("canvas");
          c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
          c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
          finish({ ratio, poster: c.toDataURL("image/jpeg", 0.8) });
        } catch { finish({ ratio }); }
      };
      try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); } catch { finish({ ratio }); }
      setTimeout(() => finish({ ratio }), 2500);
    };
    v.onerror = () => finish({ ratio: "5/4" });
    v.src = url;
  });

export const VIDEO_MAX_MB = 20; // same limit as the server

/** Turn a chosen file into a media draft shown in the composer. */
export async function pickMedia(file) {
  if (!file) return null;
  if (file.type.startsWith("image/")) {
    const c = await cropImage(file);
    return c ? { type: "image", src: c.src, ratio: c.ratio } : { error: "Could not read this image." };
  }
  if (file.type.startsWith("video/")) {
    if (file.size > VIDEO_MAX_MB * 1024 * 1024) return { error: `Video is too large (${VIDEO_MAX_MB} MB max).` };
    const src = URL.createObjectURL(file);
    const { ratio, poster } = await probeVideo(src);
    return { type: "video", src, ratio, poster, file };
  }
  return { error: "Only photos and videos are supported." };
}

/** Media draft -> payload accepted by the API (videos are sent as data URLs). */
export async function mediaPayload(m) {
  if (!m) return undefined;
  const src = m.file ? await readAsDataURL(m.file) : m.src;
  return { type: m.type, src, poster: m.poster, ratio: m.ratio };
}

// Same rule as the server: the e-mail domain decides the role.
export const DOMAIN_HELP = "Use your Horizon e-mail: @horizon-university.tn (students) or @horizon-tech.tn (teachers and staff).";
// Extra domains where any role is accepted (OPEN_DOMAINS on the server, e.g. the demo domain), loaded from /api/config.
let openDomains = [];
export const setOpenDomains = (list) => { openDomains = Array.isArray(list) ? list : []; };
export const getOpenDomains = () => openDomains;
export function rolesForEmail(email) {
  const e = (email || "").trim().toLowerCase();
  if (e.endsWith("@horizon-university.tn")) return ["student"];
  if (e.endsWith("@horizon-tech.tn")) return ["teacher", "staff"];
  if (openDomains.some((d) => e.endsWith("@" + d))) return ["student", "teacher", "staff"];
  return null;
}

export const unknownUser = (id) => ({ id, name: "Unknown member", role: "student", detail: "", bio: "", photo: null });
