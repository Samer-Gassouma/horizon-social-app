import React, { useState, useEffect, useRef } from 'react'
import Avatar from './components/Avatar'
import Icon from './components/Icon'
import Logo from './components/Logo'
import Lightbox, { lbRef } from './components/Lightbox'
import Role from './components/Role'
import Auth from './components/Auth'
import Compose from './components/Compose'
import PostCard from './components/PostCard'
import { get, post, patch, del, setToken, setAuthLostHandler, openEvents, refreshSession, logout } from './api'
import VerifyEmail from './components/VerifyEmail'
import { ROLES, timeAgo, readImage, mediaPayload, unknownUser } from './lib/util'

const PAGE = 30;
const GROUP_ICONS = ['💬', '🎮', '📚', '🎵', '🏃', '🍕', '💻', '🎨', '🐺'];
const spaceBase = (type) => (type === 'community' ? '/communities/' : '/groups/');

function App() {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('hz-theme') || 'light'; } catch { return 'light'; }
  });
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('hz-theme', theme); } catch {}
  }, [theme]);
  const toggleTheme = () => setTheme(t => t === 'dark' ? 'light' : 'dark');

  // ── session + data (everything comes from the API) ──
  const [me, setMe] = useState(null);
  const [booting, setBooting] = useState(true);
  const [users, setUsers] = useState([]);           // cache of every member we have seen
  const usersRef = useRef([]); usersRef.current = users;
  const [conns, setConns] = useState([]);           // ids of my connections
  const [invites, setInvites] = useState({ incoming: [], outgoing: [] });
  const [directory, setDirectory] = useState([]);   // for "People you may know"
  const [people, setPeople] = useState([]);         // People page results
  const [posts, setPosts] = useState([]);           // news feed
  const postsRef = useRef([]); postsRef.current = posts;
  const [hasMore, setHasMore] = useState(false);
  const [feedLoading, setFeedLoading] = useState(false);
  const [mine, setMine] = useState([]);
  const [vposts, setVposts] = useState([]);
  const [vconns, setVconns] = useState([]);
  const [convs, setConvs] = useState([]);           // [{ user, last, unread }]
  const [thread, setThread] = useState([]);
  const [communities, setCommunities] = useState([]);
  const [groups, setGroups] = useState([]);
  const [spacePosts, setSpacePosts] = useState([]);
  const [viewGroup, setViewGroup] = useState(null); // { type:'community'|'group', id }

  // ── UI state ──
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupIcon, setNewGroupIcon] = useState('💬');
  const [newGroupPrivate, setNewGroupPrivate] = useState(true);
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [confirmDelGroup, setConfirmDelGroup] = useState(false);
  const [rmId, setRmId] = useState(null);
  const [lb, setLb] = useState(null);
  lbRef.open = setLb;
  const [page, setPage] = useState("feed");
  const [tab, setTab] = useState("all");
  const [q, setQ] = useState("");
  const [chip, setChip] = useState("all");
  const [toast, setToast] = useState("");
  const [fresh, setFresh] = useState([]);
  const [edit, setEdit] = useState(null);
  const [chat, setChat] = useState(null);
  const [draft, setDraft] = useState("");
  const [viewId, setViewId] = useState(null);
  const [pw, setPw] = useState({ cur: "", next: "" });
  const [delPw, setDelPw] = useState(null); // null = closed, string = typing the password
  const tref = useRef(null);
  const photoRef = useRef(null);
  const chatRef = useRef(null); chatRef.current = chat;
  const pageRef = useRef("feed"); pageRef.current = page;
  const fetching = useRef(new Set());

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  // Run an API action; show the error as a toast instead of crashing the UI.
  const run = async (fn) => {
    try { return await fn(); } catch (e) { setToast(e.message || "Something went wrong."); }
  };

  // ── user cache ──
  const remember = (list) => {
    const arr = (Array.isArray(list) ? list : [list]).filter(Boolean);
    if (!arr.length) return;
    const map = new Map(usersRef.current.map((u) => [u.id, u]));
    arr.forEach((u) => map.set(u.id, { ...map.get(u.id), ...u }));
    usersRef.current = [...map.values()];
    setUsers(usersRef.current);
  };
  const byId = (id) => (me && id === me.id ? me : users.find((u) => u.id === id)) || unknownUser(id);
  /** Fetch members we have not seen yet (post authors, commenters, group members...). */
  const ensureUsers = async (ids) => {
    const missing = [...new Set(ids)].filter((id) => id && !usersRef.current.some((u) => u.id === id) && !fetching.current.has(id));
    if (!missing.length) return;
    missing.forEach((id) => fetching.current.add(id));
    const found = (await Promise.all(missing.map((id) => get('/users/' + id).catch(() => null)))).filter(Boolean);
    missing.forEach((id) => fetching.current.delete(id));
    remember(found);
  };
  const track = (list) => {
    const ids = [];
    list.forEach((p) => {
      ids.push(p.authorId);
      p.comments.forEach((c) => ids.push(c.authorId));
      if (p.original) ids.push(p.original.authorId);
    });
    ensureUsers(ids);
    return list;
  };

  // ── loaders ──
  const loadConns = async () => { const l = await get('/connections'); remember(l); setConns(l.map((u) => u.id)); };
  const loadInvites = async () => {
    const r = await get('/invites');
    remember([...r.incoming.map((i) => i.from), ...r.outgoing.map((i) => i.to)]);
    setInvites(r);
  };
  const loadDirectory = async () => { const l = await get('/users?limit=60'); remember(l); setDirectory(l); };
  const loadConvs = async () => { const r = await get('/conversations'); remember(r.conversations.map((c) => c.user)); setConvs(r.conversations); };
  const loadCommunities = async () => setCommunities(await get('/communities'));
  const loadGroups = async () => { const l = await get('/groups'); ensureUsers(l.flatMap((g) => g.members)); setGroups(l); };
  const loadFeed = async (reset = true) => {
    setFeedLoading(true);
    try {
      const before = !reset && postsRef.current.length ? '&before=' + postsRef.current[postsRef.current.length - 1].at : '';
      const list = track(await get(`/posts?limit=${PAGE}&role=${tab}${before}`));
      setPosts((ps) => (reset ? list : [...ps, ...list.filter((n) => !ps.some((p) => p.id === n.id))]));
      setHasMore(list.length === PAGE);
    } catch (e) { setToast(e.message); }
    finally { setFeedLoading(false); }
  };

  // ── session ──
  const resetAll = () => {
    setMe(null); setUsers([]); usersRef.current = []; setConns([]); setInvites({ incoming: [], outgoing: [] });
    setDirectory([]); setPeople([]); setPosts([]); setMine([]); setVposts([]); setVconns([]); setConvs([]); setThread([]);
    setCommunities([]); setGroups([]); setSpacePosts([]); setViewGroup(null); setChat(null); setEdit(null);
    setQ(""); setChip("all"); setTab("all"); setPage("feed"); setViewId(null); setFresh([]); setDelPw(null);
  };
  const signOut = () => { logout(); resetAll(); };
  useEffect(() => {
    setAuthLostHandler(() => { setToken(null); resetAll(); setToast("Your session expired. Please sign in again."); });
    // The e-mail link opens /?verify=<token>: confirm it, then clean the URL.
    const params = new URLSearchParams(window.location.search);
    const vt = params.get("verify");
    let linkError = null;
    const confirm = vt
      ? post('/auth/verify', { token: vt }).then(() => setToast("E-mail confirmed. Welcome to Horizon!"))
        // an old or already used link is fine if the account is confirmed anyway (checked after the refresh below)
        .catch((e) => { linkError = e.message; })
        .finally(() => window.history.replaceState(null, "", window.location.pathname))
      : Promise.resolve();
    // Silent sign-in from the httpOnly refresh cookie (no token is kept in localStorage).
    confirm.then(() => refreshSession()).then((r) => {
      if (r) { remember(r.user); setMe(r.user); }
      if (linkError) setToast(r && r.user && r.user.verified ? "Your e-mail is already confirmed. Welcome to Horizon!" : linkError);
    }).finally(() => setBooting(false));
  }, []);
  const startSession = (r, first, msg) => { setToken(r.token); remember(r.user); setMe(r.user); setPage(first); setToast(msg); };
  const signIn = async ({ email, password }) => {
    try { startSession(await post('/auth/signin', { email: email.trim(), password }), "feed", "Signed in"); }
    catch (e) { return e.message; }
  };
  const signUp = async (f) => {
    try {
      startSession(await post('/auth/signup', { name: f.name.trim(), email: f.email.trim(), password: f.password, role: f.role, detail: f.detail.trim() }),
        "profile", "Account created. Confirm your school e-mail to continue.");
    } catch (e) { return e.message; }
  };

  // first load once signed in (and once the school e-mail is confirmed)
  const myId = me && me.verified ? me.id : null;
  useEffect(() => {
    if (!myId) return;
    run(() => Promise.all([loadConns(), loadInvites(), loadDirectory(), loadConvs(), loadCommunities(), loadGroups()]));
  }, [myId]);
  useEffect(() => { if (myId) loadFeed(true); }, [myId, tab]);

  // new posts from my connections: the API has no push for posts, so poll every 30 s
  useEffect(() => {
    if (!myId) return;
    const t = setInterval(async () => {
      if (document.hidden) return;
      try {
        const list = await get(`/posts?limit=${PAGE}&role=${tab}`);
        const cur = postsRef.current;
        const newer = list.filter((p) => !cur.some((x) => x.id === p.id) && p.at > ((cur[0] && cur[0].at) || 0));
        track(list);
        const latest = new Map(list.map((p) => [p.id, p]));
        setPosts((ps) => [...newer, ...ps.map((p) => latest.get(p.id) || p)].sort((a, b) => b.at - a.at));
        if (newer.length) {
          setFresh((f) => [...f, ...newer.map((p) => p.id)]);
          const other = newer.find((p) => p.authorId !== myId);
          if (other) { await ensureUsers([other.authorId]); setToast(byIdRef.current(other.authorId).name + " just posted"); }
        }
      } catch {}
    }, 30000);
    return () => clearInterval(t);
  }, [myId, tab]);
  const byIdRef = useRef(byId); byIdRef.current = (id) => usersRef.current.find((u) => u.id === id) || unknownUser(id);

  // ── real time (SSE) ──
  const H = useRef({});
  H.current = {
    message: (m) => {
      const viewing = pageRef.current === "messages" && chatRef.current === m.from;
      if (viewing) {
        setThread((t) => (t.some((x) => x.id === m.id) ? t : [...t, m]));
        post(`/messages/${m.from}/read`).catch(() => {});
      } else {
        const u = byIdRef.current(m.from);
        setToast("New message from " + u.name);
      }
      setConvs((cs) => {
        if (!cs.some((c) => c.user.id === m.from)) { run(loadConvs); return cs; }
        return cs.map((c) => (c.user.id === m.from ? { ...c, last: m, unread: viewing ? 0 : c.unread + 1 } : c))
          .sort((x, y) => ((y.last && y.last.at) || 0) - ((x.last && x.last.at) || 0));
      });
    },
    invite: (inv) => {
      remember(inv.from);
      setInvites((i) => (i.incoming.some((x) => x.id === inv.id) ? i : { ...i, incoming: [inv, ...i.incoming] }));
      setToast(inv.from.name + " sent you an invite");
    },
    "invite:accepted": (d) => {
      remember(d.user); setToast(d.user.name + " accepted your invite");
      run(() => Promise.all([loadConns(), loadInvites(), loadConvs()])); loadFeed(true);
    },
    "invite:cancelled": (d) => setInvites((i) => ({ ...i, incoming: i.incoming.filter((x) => x.id !== d.id) })),
    "connection:removed": (d) => {
      run(() => Promise.all([loadConns(), loadConvs()]));
      if (chatRef.current === d.userId) setChat(null);
      loadFeed(true);
    },
    "group:added": (d) => { setToast("You were added to the group " + d.name); run(loadGroups); },
    open: () => { run(() => Promise.all([loadConns(), loadInvites(), loadConvs()])); },
  };
  useEffect(() => {
    if (!myId) return;
    const names = ["message", "invite", "invite:accepted", "invite:cancelled", "connection:removed", "group:added", "open"];
    const h = {};
    names.forEach((n) => { h[n] = (d) => H.current[n] && H.current[n](d); });
    return openEvents(h);
  }, [myId]);

  // ── People page ──
  useEffect(() => {
    if (!myId || page !== "people") return;
    const t = setTimeout(() => {
      get(`/users?limit=200&role=${chip}&q=${encodeURIComponent(q.trim())}`).then((l) => { remember(l); setPeople(l); }).catch((e) => setToast(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [myId, page, q, chip]);

  // ── Profiles ──
  useEffect(() => {
    if (!myId || page !== "profile") return;
    get(`/users/${myId}/posts?limit=50`).then((l) => setMine(track(l))).catch((e) => setToast(e.message));
  }, [myId, page]);
  useEffect(() => {
    if (!myId || page !== "user" || !viewId) return;
    setVposts([]); setVconns([]);
    get('/users/' + viewId).then(remember).catch((e) => setToast(e.message));
    get(`/users/${viewId}/posts?limit=50`).then((l) => setVposts(track(l))).catch(() => {});
    get(`/users/${viewId}/connections`).then((l) => { remember(l); setVconns(l.map((u) => u.id)); }).catch(() => {});
  }, [myId, page, viewId]);

  // ── Messages ──
  useEffect(() => {
    if (!myId || !chat || page !== "messages") { if (!chat) setThread([]); return; }
    let on = true;
    setThread([]);
    (async () => {
      try {
        const t = await get('/messages/' + chat);
        if (!on) return;
        setThread(t);
        await post(`/messages/${chat}/read`);
        setConvs((cs) => cs.map((c) => (c.user.id === chat ? { ...c, unread: 0 } : c)));
      } catch (e) { on && setToast(e.message); }
    })();
    return () => { on = false; };
  }, [myId, chat, page]);
  useEffect(() => { if (tref.current) tref.current.scrollTop = tref.current.scrollHeight; }, [thread, chat]);

  // ── Communities / groups: posts of the opened space ──
  const curCommunity = viewGroup && viewGroup.type === 'community' ? communities.find((x) => x.id === viewGroup.id) : null;
  const curGroup = viewGroup && viewGroup.type === 'group' ? groups.find((x) => x.id === viewGroup.id) : null;
  const curSpace = curCommunity || curGroup;
  const spaceJoined = !!(curSpace && curSpace.joined);
  useEffect(() => {
    setSpacePosts([]); setConfirmDelGroup(false);
    if (!viewGroup || !spaceJoined) return;
    let on = true;
    get(spaceBase(viewGroup.type) + viewGroup.id + '/posts?limit=50').then((l) => on && setSpacePosts(track(l))).catch((e) => on && setToast(e.message));
    return () => { on = false; };
  }, [viewGroup && viewGroup.id, spaceJoined]);

  // ── invites / network ──
  const incoming = invites.incoming;
  const sentTo = (id) => invites.outgoing.find((r) => r.to.id === id);
  const incFrom = (id) => invites.incoming.find((r) => r.from.id === id);
  const sendInvite = (id) => run(async () => {
    const r = await post('/invites', { to: id });
    if (r.connected) { setToast("You are now connected with " + r.user.name); await Promise.all([loadConns(), loadInvites(), loadConvs()]); loadFeed(true); }
    else { setInvites((i) => ({ ...i, outgoing: [r, ...i.outgoing] })); setToast("Invite sent to " + r.to.name); }
  });
  const cancelInvite = (id) => run(async () => {
    const inv = sentTo(id); if (!inv) return;
    await del('/invites/' + inv.id);
    setInvites((i) => ({ ...i, outgoing: i.outgoing.filter((x) => x.id !== inv.id) })); setToast("Invite canceled");
  });
  const acceptInvite = (rid) => run(async () => {
    const r = await post(`/invites/${rid}/accept`);
    setInvites((i) => ({ ...i, incoming: i.incoming.filter((x) => x.id !== rid) }));
    setToast("You are now connected with " + r.user.name);
    await Promise.all([loadConns(), loadConvs()]); loadFeed(true);
  });
  const declineInvite = (rid) => run(async () => {
    await post(`/invites/${rid}/decline`);
    setInvites((i) => ({ ...i, incoming: i.incoming.filter((x) => x.id !== rid) })); setToast("Invite declined");
  });
  const disconnect = (id) => run(async () => {
    await del('/connections/' + id);
    setRmId(null); if (chat === id) setChat(null); setToast("Connection removed");
    await Promise.all([loadConns(), loadConvs()]); loadFeed(true);
  });

  // ── posts ──
  const patchPost = (id, fn) => {
    const f = (ps) => ps.map((p) => (p.id === id ? fn(p) : p));
    setPosts(f); setMine(f); setVposts(f); setSpacePosts(f);
  };
  const dropPost = (id) => {
    const f = (ps) => ps.filter((p) => p.id !== id);
    setPosts(f); setMine(f); setVposts(f); setSpacePosts(f);
  };
  const addToFeed = (p) => {
    if (tab === "all" || tab === me.role) setPosts((ps) => [p, ...ps]);
    setMine((ps) => [p, ...ps]);
  };
  const add = async (text, media, announcement = false) => {
    try {
      const p = await post('/posts', { text, media: await mediaPayload(media), ...(announcement ? { announcement: true } : {}) });
      addToFeed(p); setToast(announcement ? "Announcement published to the whole campus" : "Posted"); return true;
    } catch (e) { setToast(e.message); return false; }
  };
  const postToSpace = async (text, media) => {
    try {
      const p = await post(spaceBase(viewGroup.type) + viewGroup.id + '/posts', { text, media: await mediaPayload(media) });
      setSpacePosts((ps) => [p, ...ps]); return true;
    } catch (e) { setToast(e.message); return false; }
  };
  const act = {
    like: (id) => run(async () => { const r = await post(`/posts/${id}/like`); patchPost(id, (p) => ({ ...p, likes: r.likes })); }),
    comment: (id, text) => run(async () => { const c = await post(`/posts/${id}/comments`, { text }); patchPost(id, (p) => ({ ...p, comments: [...p.comments, c] })); }),
    delComment: (id, cid) => run(async () => { await del(`/posts/${id}/comments/${cid}`); patchPost(id, (p) => ({ ...p, comments: p.comments.filter((c) => c.id !== cid) })); }),
    del: (id) => run(async () => { await del('/posts/' + id); dropPost(id); setToast("Post deleted"); }),
    edit: (id, text, rmMedia) => run(async () => { const np = await patch('/posts/' + id, { text, removeMedia: rmMedia }); patchPost(id, (p) => ({ ...p, ...np })); setToast("Post updated"); }),
    share: (id) => run(async () => { const p = await post('/posts', { sharedFrom: id }); track([p]); addToFeed(p); setToast("Shared to your feed"); }),
  };

  // ── messages actions ──
  const unreadTotal = convs.reduce((n, c) => n + c.unread, 0);
  const sendMsg = () => {
    const t = draft.trim();
    if (!t || !chat) return;
    setDraft("");
    run(async () => {
      const m = await post('/messages/' + chat, { text: t });
      setThread((th) => [...th, m]);
      setConvs((cs) => cs.map((c) => (c.user.id === m.to ? { ...c, last: m } : c)).sort((x, y) => ((y.last && y.last.at) || 0) - ((x.last && x.last.at) || 0)));
    });
  };

  // ── profile actions ──
  const saveProfile = (body, okMsg) => run(async () => { const u = await patch('/users/me', body); remember(u); setMe(u); setToast(okMsg); return true; });
  const saveEdit = async () => { if (await saveProfile({ name: edit.name, detail: edit.detail, bio: edit.bio }, "Profile updated")) setEdit(null); };
  const changePhoto = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    const src = f.type.startsWith("image/") ? await readImage(f, 320) : null;
    if (!src) return setToast("Choose an image file.");
    saveProfile({ photo: src }, "Photo updated");
  };
  const removePhoto = () => saveProfile({ photo: null }, "Photo removed");
  const changePassword = () => run(async () => {
    if (pw.next.length < 8) return setToast("New password must be at least 8 characters.");
    const r = await post('/auth/password', { current: pw.cur, next: pw.next });
    setToken(r.token); setPw({ cur: "", next: "" }); setToast("Password changed");
  });
  const deleteAccount = () => run(async () => {
    await del('/users/me', { password: delPw });
    await logout(); resetAll(); setToast("Your account was deleted.");
  });

  // ── communities / groups actions ──
  const swap = (setter) => (g) => setter((l) => l.map((x) => (x.id === g.id ? g : x)));
  const joinCommunity = (id) => run(async () => { swap(setCommunities)(await post(`/communities/${id}/join`)); });
  const leaveCommunity = (id) => run(async () => { swap(setCommunities)(await post(`/communities/${id}/leave`)); });
  const joinGroup = (id) => run(async () => { const g = await post(`/groups/${id}/join`); ensureUsers(g.members); swap(setGroups)(g); });
  const leaveGroup = (id) => run(async () => { await post(`/groups/${id}/leave`); setViewGroup(null); await loadGroups(); });
  const createGroup = () => run(async () => {
    if (!newGroupName.trim()) return;
    const g = await post('/groups', { name: newGroupName.trim(), icon: newGroupIcon, private: newGroupPrivate });
    setGroups((gs) => [g, ...gs]); setNewGroupName(''); setShowNewGroup(false);
  });
  const addMember = (gid, uid) => run(async () => { const g = await post(`/groups/${gid}/members`, { userId: uid }); swap(setGroups)(g); });
  const removeMember = (gid, uid) => run(async () => { await del(`/groups/${gid}/members/${uid}`); setGroups((gs) => gs.map((g) => (g.id === gid ? { ...g, members: g.members.filter((m) => m !== uid) } : g))); });
  const deleteGroup = (gid) => run(async () => { await del('/groups/' + gid); setViewGroup(null); setToast("Group deleted"); await loadGroups(); });

  // ── navigation ──
  const openChat = (id) => { setChat(id); setPage("messages"); };
  const openProfile = (id) => {
    if (id === myId) setPage("profile");
    else { setViewId(id); setPage("user"); }
    window.scrollTo(0, 0);
  };
  const goPage = (id) => {
    if (id === "messages") setChat(window.innerWidth <= 768 ? null : (convs[0] && convs[0].user.id) || null);
    setViewGroup(null);
    setPage(id);
  };

  if (booting) return <div className="app"><p className="muted empty">Loading...</p></div>;
  if (!me)
    return (
      <div className="app">
        {toast && <div className="toast" role="status">{toast}</div>}
        <Auth onSignIn={signIn} onSignUp={signUp} />
      </div>
    );
  if (!me.verified)
    return (
      <div className="app">
        {toast && <div className="toast" role="status">{toast}</div>}
        <VerifyEmail me={me} notify={setToast} onSignOut={signOut} onVerified={(u) => { remember(u); setMe(u); setToast("E-mail confirmed. Welcome to Horizon!"); }} />
      </div>
    );

  const suggestions = directory.filter((u) => !conns.includes(u.id) && u.id !== myId).slice(0, 3);
  const vu = viewId ? byId(viewId) : null;
  const cu = chat ? byId(chat) : null;
  const myGroups = groups.filter((g) => g.joined);
  const publicGroups = groups.filter((g) => !g.joined && !g.private);
  const nav = [
    { id: "feed", label: "News Feed", icon: "feed" },
    { id: "communities", label: "Communities", icon: "people" },
    { id: "groups", label: "My Groups", icon: "message" },
    { id: "people", label: "People", icon: "people", badge: incoming.length },
    { id: "messages", label: "Messages", icon: "message", badge: unreadTotal },
    { id: "profile", label: "My Profile", icon: "user" },
  ];

  const ConnBtn = ({ u }) => {
    if (conns.includes(u.id))
      return rmId === u.id ? (
        <button className="mini danger" autoFocus onBlur={() => setRmId(null)} onClick={() => disconnect(u.id)}>Remove?</button>
      ) : (
        <button className="mini on" onClick={() => setRmId(u.id)}><Icon n="check" s={14} /> Connected</button>
      );
    const inc = incFrom(u.id);
    if (inc)
      return (
        <span className="btnrow inv-acts">
          <button className="mini ok" onClick={() => acceptInvite(inc.id)}>Accept</button>
          <button className="mini on" onClick={() => declineInvite(inc.id)}>Decline</button>
        </span>
      );
    if (sentTo(u.id)) return <button className="mini pending" title="Click to cancel" onClick={() => cancelInvite(u.id)}>Invite sent</button>;
    return <button className="mini" onClick={() => sendInvite(u.id)}><Icon n="plus" s={14} /> Connect</button>;
  };
  const invitesBlock = incoming.length > 0 && (
    <div className="invites">
      <h3>Invitations <span className="count">{incoming.length}</span></h3>
      {incoming.map((r) => {
        const u = byId(r.from.id);
        return (
          <div className="inv" key={r.id}>
            <button className="avbtn" onClick={() => openProfile(u.id)} aria-label={"View " + u.name + "'s profile"}><Avatar u={u} size={44} /></button>
            <div className="grow">
              <button className="uname" onClick={() => openProfile(u.id)}>{u.name}</button>
              <span className="muted small">{ROLES[u.role].label}<span className="inv-detail"> · {u.detail || "—"}</span> · {timeAgo(r.at)}</span>
            </div>
            <div className="btnrow">
              <button className="mini ok" onClick={() => acceptInvite(r.id)}>Accept</button>
              <button className="mini on" onClick={() => declineInvite(r.id)}>Decline</button>
            </div>
          </div>
        );
      })}
    </div>
  );
  const card = (p, extra = {}) => <PostCard key={p.id} p={p} byId={byId} meId={myId} act={act} onUser={openProfile} {...extra} />;
  const backBtn = <button className="mini" style={{ marginBottom: 16 }} onClick={() => setViewGroup(null)}>← Back</button>;

  return (
    <div className="app">
      {lb && <Lightbox m={lb} onClose={() => setLb(null)} />}
      {toast && <div className="toast" role="status">{toast}</div>}

      <div className="topbar">
        <Logo h={46} />
        <div className="search"><Icon n="search" s={17} /><input id="search" value={q} onChange={(e) => { setQ(e.target.value); setViewGroup(null); setPage("people"); }} placeholder="Search people, majors, specialities..." /></div>
        <div className="top-right">
          <button className="me" onClick={() => goPage("profile")}>
            <Avatar u={me} size={44} />
            <div><small>Welcome,</small><strong>{me.name.split(" ")[0]}</strong></div>
          </button>
          <button className="mini signout" onClick={signOut}>Sign out</button>
          <button onClick={toggleTheme} style={{width:38,height:38,borderRadius:'50%',display:'grid',placeItems:'center',fontSize:18,background:'var(--bg)',boxShadow:'var(--shadow-nm)',border:'none',cursor:'pointer'}} title={theme==='dark'?'Day mode':'Night mode'}>
            {theme === 'dark' ? '☀️' : '🌙'}
          </button>
        </div>
      </div>

      <div className="layout">
        <aside className="side">
          <nav>
            {nav.map((n) => (
              <button key={n.id} className={"nav-item" + (page === n.id ? " active" : "")} onClick={() => goPage(n.id)}>
                <span className="n-ico"><Icon n={n.icon} s={19} /></span>{n.label}
                {n.badge > 0 && <em>{n.badge}</em>}
              </button>
            ))}
            <button className="nav-item" onClick={signOut}><span className="n-ico"><Icon n="logout" s={19} /></span>Sign out</button>
          </nav>
          <div className="boost">
            <h4>Grow your<br />network</h4>
            <p>Connect with classmates and teachers to fill your feed.</p>
            <button className="cta" onClick={() => goPage("people")}>Find people</button>
          </div>
        </aside>

        <main className="feed">
          {page === "feed" && (
            <>
              <div className="feed-head"><h2>News Feed</h2><span className="live">Live</span></div>
              {invitesBlock}
              <Compose me={me} onPost={add} notify={setToast} allowAnnounce />
              <div className="tabs">
                {[["all", "All"], ["student", "Students"], ["teacher", "Teachers"], ["staff", "Staff"]].map(([k, l]) => (
                  <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
                ))}
              </div>
              {posts.map((p) => card(p, { fresh: fresh.includes(p.id) }))}
              {feedLoading && posts.length === 0 && <p className="muted empty">Loading...</p>}
              {!feedLoading && posts.length === 0 && (
                <p className="muted empty">Nothing here yet. <button className="link" onClick={() => goPage("people")}>Connect with people</button> to see their posts.</p>
              )}
              {hasMore && <p style={{ textAlign: "center" }}><button className="mini" disabled={feedLoading} onClick={() => loadFeed(false)}>{feedLoading ? "Loading..." : "Load more"}</button></p>}
            </>
          )}

          {page === "communities" && (
            !curCommunity ? (
              <>
                <div className="feed-head"><h2>🌍 Communities</h2></div>
                {communities.map((c) => (
                  <div key={c.id} className="post" style={{ display: 'flex', gap: 14, alignItems: 'flex-start', cursor: 'pointer' }} onClick={() => setViewGroup({ type: 'community', id: c.id })}>
                    <div style={{ fontSize: 40, lineHeight: 1, flexShrink: 0 }}>{c.icon}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>{c.name}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 10 }}>{c.desc}</div>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{c.members.length} members</span>
                        <button className={c.joined ? 'mini on' : 'mini'} onClick={(e) => { e.stopPropagation(); c.joined ? leaveCommunity(c.id) : joinCommunity(c.id); }}>
                          {c.joined ? '✓ Joined' : 'Join'}
                        </button>
                      </div>
                    </div>
                    <span style={{ color: 'var(--muted)', alignSelf: 'center', fontSize: 20 }}>›</span>
                  </div>
                ))}
                {communities.length === 0 && <p className="muted empty">No communities yet.</p>}
              </>
            ) : (
              <div>
                {backBtn}
                <div className="post" style={{ marginBottom: 16, textAlign: 'center', padding: '28px 22px' }}>
                  <div style={{ fontSize: 56, marginBottom: 10 }}>{curCommunity.icon}</div>
                  <h2 style={{ fontSize: 22, fontWeight: 800, marginBottom: 6 }}>{curCommunity.name}</h2>
                  <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 14 }}>{curCommunity.desc}</p>
                  <div style={{ display: 'flex', gap: 24, justifyContent: 'center', marginBottom: 16 }}>
                    <div style={{ textAlign: 'center' }}><b style={{ fontSize: 20 }}>{curCommunity.members.length}</b><div style={{ fontSize: 12, color: 'var(--muted)' }}>Members</div></div>
                    {spaceJoined && <div style={{ textAlign: 'center' }}><b style={{ fontSize: 20 }}>{spacePosts.length}</b><div style={{ fontSize: 12, color: 'var(--muted)' }}>Posts</div></div>}
                  </div>
                  <button className={curCommunity.joined ? 'mini on' : 'new'} style={{ minWidth: 140, padding: '11px 28px' }}
                    onClick={() => curCommunity.joined ? leaveCommunity(curCommunity.id) : joinCommunity(curCommunity.id)}>
                    {curCommunity.joined ? '✓ Joined — Leave' : 'Join Community'}
                  </button>
                </div>
                {!curCommunity.joined ? (
                  <div style={{ background: 'var(--tint)', borderRadius: 16, padding: '16px 20px', marginBottom: 16, display: 'flex', gap: 14, alignItems: 'center' }}>
                    <span style={{ fontSize: 28 }}>🔒</span>
                    <div style={{ flex: 1 }}>
                      <b>Join to see the posts</b>
                      <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 3 }}>Join the community to read, post and like.</div>
                    </div>
                    <button className="new" onClick={() => joinCommunity(curCommunity.id)}>Join</button>
                  </div>
                ) : (
                  <>
                    <Compose me={me} onPost={postToSpace} notify={setToast} />
                    {spacePosts.map((p) => card(p))}
                    {spacePosts.length === 0 && <div className="empty muted" style={{ paddingTop: 40 }}>Be the first to post! 👋</div>}
                  </>
                )}
              </div>
            )
          )}

          {page === "groups" && (
            !curGroup ? (
              <>
                <div className="feed-head">
                  <h2>🔒 My Groups</h2>
                  <button className="new" onClick={() => setShowNewGroup((v) => !v)}>+ New Group</button>
                </div>
                {showNewGroup && (
                  <div className="post" style={{ marginBottom: 16 }}>
                    <div style={{ fontWeight: 700, marginBottom: 10 }}>Create a new group</div>
                    <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                      {GROUP_ICONS.map((em) => (
                        <button key={em} style={{ fontSize: 22, padding: '4px 8px', borderRadius: 10, background: newGroupIcon === em ? 'var(--accent)' : 'var(--bg)', color: newGroupIcon === em ? '#fff' : 'inherit', boxShadow: 'var(--shadow-nm)', border: 'none', cursor: 'pointer' }} onClick={() => setNewGroupIcon(em)}>{em}</button>
                      ))}
                    </div>
                    <input className="inp" maxLength={60} placeholder="Group name..." value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && createGroup()} style={{ marginBottom: 10 }} />
                    <label className="chk" style={{ display: 'block', marginBottom: 10 }}><input type="checkbox" checked={newGroupPrivate} onChange={(e) => setNewGroupPrivate(e.target.checked)} /> Private (only people you add can see it)</label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="new" onClick={createGroup} disabled={!newGroupName.trim()}>Create</button>
                      <button className="mini" onClick={() => setShowNewGroup(false)}>Cancel</button>
                    </div>
                  </div>
                )}
                {myGroups.length === 0 && !showNewGroup && <div className="empty muted">You are not in any group yet. Create one!</div>}
                {myGroups.map((g) => (
                  <div key={g.id} className="post" style={{ display: 'flex', gap: 14, alignItems: 'center', cursor: 'pointer' }} onClick={() => setViewGroup({ type: 'group', id: g.id })}>
                    <div style={{ fontSize: 36, lineHeight: 1, flexShrink: 0 }}>{g.icon}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 3 }}>{g.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>{g.private ? '🔒 Private' : '🌐 Public'} · {g.members.length} members{g.owner === myId && ' · Admin'}</div>
                    </div>
                    <span style={{ color: 'var(--muted)', fontSize: 20 }}>›</span>
                  </div>
                ))}
                {publicGroups.length > 0 && <h4 style={{ margin: '18px 0 12px' }}>Public groups to join</h4>}
                {publicGroups.map((g) => (
                  <div key={g.id} className="post" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                    <div style={{ fontSize: 36, lineHeight: 1, flexShrink: 0 }}>{g.icon}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 3 }}>{g.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>🌐 Public · {g.members.length} members</div>
                    </div>
                    <button className="mini" onClick={() => joinGroup(g.id)}>Join</button>
                  </div>
                ))}
              </>
            ) : (() => {
              const g = curGroup;
              const isOwner = g.owner === myId;
              const addable = conns.filter((id) => !g.members.includes(id));
              return (
                <div>
                  {backBtn}
                  <div className="post" style={{ marginBottom: 16, textAlign: 'center', padding: '24px 22px' }}>
                    <div style={{ fontSize: 52, marginBottom: 8 }}>{g.icon}</div>
                    <h2 style={{ fontSize: 20, fontWeight: 800, marginBottom: 4 }}>{g.name}</h2>
                    <div style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 14 }}>
                      {g.private ? '🔒 Private group' : '🌐 Public group'} · {g.members.length} members{isOwner && ' · You are the admin'}
                    </div>
                    {!isOwner && g.joined && <button className="mini" style={{ color: 'var(--danger)' }} onClick={() => leaveGroup(g.id)}>Leave group</button>}
                    {!g.joined && !g.private && <button className="new" onClick={() => joinGroup(g.id)}>Join group</button>}
                    {isOwner && (confirmDelGroup ? (
                      <div className="confirm"><span>Delete this group and all its posts?</span>
                        <button className="solid" onClick={() => deleteGroup(g.id)}>Yes, delete</button>
                        <button onClick={() => setConfirmDelGroup(false)}>Cancel</button></div>
                    ) : <button className="mini" style={{ color: 'var(--danger)' }} onClick={() => setConfirmDelGroup(true)}>Delete group</button>)}
                  </div>

                  <div className="post" style={{ marginBottom: 16 }}>
                    <div style={{ fontWeight: 700, marginBottom: 10 }}>Members ({g.members.length})</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                      {g.members.map((mid) => {
                        const u = byId(mid);
                        return (
                          <div key={mid} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--tint)', borderRadius: 999, padding: '4px 12px 4px 4px' }}>
                            <Avatar u={u} size={28} /><span style={{ fontSize: 13, fontWeight: 600 }}>{u.name.split(' ')[0]}</span>
                            {mid === g.owner && <span style={{ fontSize: 11, color: 'var(--accent)' }}>Admin</span>}
                            {isOwner && mid !== g.owner && <button aria-label={"Remove " + u.name} title="Remove from group" style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--muted)' }} onClick={() => removeMember(g.id, mid)}>✕</button>}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {isOwner && (
                    <div className="post" style={{ marginBottom: 16 }}>
                      <div style={{ fontWeight: 700, marginBottom: 10 }}>➕ Add a connection</div>
                      {addable.length === 0 ? <p className="muted small">All your connections are already in this group.</p> : (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {addable.map((id) => {
                            const u = byId(id);
                            return <button key={id} className="mini" style={{ display: 'flex', alignItems: 'center', gap: 6 }} onClick={() => addMember(g.id, id)}><Avatar u={u} size={22} />{u.name.split(' ')[0]}</button>;
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {g.joined && (
                    <>
                      <Compose me={me} onPost={postToSpace} notify={setToast} />
                      {spacePosts.map((p) => card(p, { canMod: isOwner }))}
                      {spacePosts.length === 0 && <div className="empty muted" style={{ paddingTop: 30 }}>No posts yet — be the first! 👋</div>}
                    </>
                  )}
                </div>
              );
            })()
          )}

          {page === "people" && (
            <>
              <div className="feed-head"><h2>People</h2></div>
              {invitesBlock}
              <div className="chips">
                {[["all", "Everyone"], ["student", "Students"], ["teacher", "Teachers"], ["staff", "Staff"]].map(([k, l]) => (
                  <button key={k} className={chip === k ? "on" : ""} onClick={() => setChip(k)}>{l}</button>
                ))}
              </div>
              <div className="people">
                {people.map((u) => (
                  <div className="pcard" key={u.id}>
                    <button className="who" onClick={() => openProfile(u.id)} aria-label={"View " + u.name + "'s profile"}><Avatar u={u} size={60} /><strong>{u.name}</strong></button>
                    <div className="pbadges"><Role r={u.role} v={u.verified} /></div>
                    <span className="muted small pdetail">{u.detail || "—"}</span>
                    <div className="pacts">
                      <ConnBtn u={u} />
                      {conns.includes(u.id) && <button className="mini" onClick={() => openChat(u.id)}><Icon n="message" s={14} /> Message</button>}
                    </div>
                  </div>
                ))}
              </div>
              {people.length === 0 && <p className="muted empty">No one matches your search.</p>}
            </>
          )}

          {page === "messages" && (
            <div className={"mbox" + (chat ? " open" : "")}>
              <div className="mlist">
                <div className="feed-head"><h2>Messages</h2></div>
                {convs.map((c) => (
                  <button key={c.user.id} className={"conv" + (chat === c.user.id ? " on" : "")} onClick={() => setChat(c.user.id)}>
                    <Avatar u={byId(c.user.id)} size={42} />
                    <div className="grow">
                      <strong>{c.user.name}</strong>
                      <span className="muted small">{c.last ? (c.last.from === myId ? "You: " : "") + c.last.text : "Say hello"}</span>
                    </div>
                    {c.unread > 0 && <b className="ubadge">{c.unread}</b>}
                  </button>
                ))}
                {convs.length === 0 && <p className="muted small empty">Connect with people to start chatting.</p>}
              </div>
              <div className="thread">
                {cu ? (
                  <>
                    <div className="thead">
                      <button className="back" onClick={() => setChat(null)} aria-label="Back"><Icon n="back" s={22} /></button>
                      <Avatar u={cu} size={40} />
                      <div><button className="uname" onClick={() => openProfile(cu.id)}><strong>{cu.name}</strong></button><div><Role r={cu.role} v={cu.verified} /></div></div>
                    </div>
                    <div className="tmsgs" ref={tref}>
                      {thread.map((m) => (
                        <div key={m.id} className={"tb " + (m.from === myId ? "mine" : "theirs")}>{m.text}<time>{timeAgo(m.at)}</time></div>
                      ))}
                      {thread.length === 0 && <p className="muted small empty">No messages yet. Say hi!</p>}
                    </div>
                    <div className="composer">
                      <input id="msg-input" maxLength={2000} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && sendMsg()} placeholder="Type a message..." />
                      <button className="send" onClick={sendMsg} aria-label="Send"><Icon n="send" s={16} /></button>
                    </div>
                  </>
                ) : (
                  <p className="muted empty">Select a conversation.</p>
                )}
              </div>
            </div>
          )}

          {page === "user" && vu && (
            <>
              <button className="mini on" style={{ marginBottom: 16 }} onClick={() => setPage("people")}><Icon n="back" s={14} /> Back</button>
              <div className="prof">
                <Avatar u={vu} size={84} />
                <div style={{ flex: 1, minWidth: 240 }}>
                  <h2>{vu.name}</h2>
                  <Role r={vu.role} v={vu.verified} />
                  <div className="muted" style={{ marginTop: 6 }}>{ROLES[vu.role].field}: {vu.detail || "—"}</div>
                  <div className="kpis"><span><b>{vconns.length}</b><small className="muted">Connections</small></span><span><b>{vposts.length}</b><small className="muted">Posts</small></span></div>
                </div>
                <div className="pbtns">
                  <ConnBtn u={vu} />
                  {conns.includes(vu.id) && <button className="mini" onClick={() => openChat(vu.id)}><Icon n="message" s={14} /> Message</button>}
                </div>
              </div>
              {vu.bio && <p className="panel">{vu.bio}</p>}
              <h4 style={{ margin: "6px 0 12px" }}>Posts</h4>
              {vposts.map((p) => card(p))}
              {vposts.length === 0 && <p className="muted empty">{vu.name.split(" ")[0]} has not posted yet.</p>}
            </>
          )}

          {page === "profile" && (
            <>
              <div className="prof">
                <div className="phwrap">
                  <Avatar u={me} size={84} />
                  <button className="cam" onClick={() => photoRef.current.click()} aria-label="Change photo"><Icon n="camera" s={14} /></button>
                  <input ref={photoRef} type="file" accept="image/*" hidden onChange={changePhoto} />
                </div>
                <div style={{ flex: 1, minWidth: 240 }}>
                  <h2>{me.name}</h2>
                  <Role r={me.role} v={me.verified} />
                  <div className="muted" style={{ marginTop: 6 }}>{ROLES[me.role].field}: {me.detail || "—"}</div>
                  <div className="kpis"><span><b>{conns.length}</b><small className="muted">Connections</small></span><span><b>{mine.length}</b><small className="muted">Posts</small></span></div>
                </div>
                {!edit && (
                  <div className="pbtns">
                    <button className="mini" onClick={() => setEdit({ name: me.name, detail: me.detail, bio: me.bio || "" })}>Edit profile</button>
                    {me.photo && <button className="mini on" onClick={removePhoto}>Remove photo</button>}
                    <button className="mini on" onClick={signOut}>Sign out</button>
                  </div>
                )}
              </div>
              {edit ? (
                <div className="panel">
                  <label className="fld">Full name<input id="e-name" className="inp" maxLength={100} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
                  <label className="fld">{ROLES[me.role].field}<input id="e-detail" className="inp" maxLength={100} value={edit.detail} onChange={(e) => setEdit({ ...edit, detail: e.target.value })} /></label>
                  <label className="fld">Bio<textarea id="e-bio" className="inp" rows={3} maxLength={500} value={edit.bio} onChange={(e) => setEdit({ ...edit, bio: e.target.value })} /></label>
                  <button className="new" onClick={saveEdit}>Save</button>{" "}
                  <button className="mini" onClick={() => setEdit(null)}>Cancel</button>
                </div>
              ) : (
                me.bio && <p className="panel">{me.bio}</p>
              )}

              <h4 style={{ margin: "6px 0 12px" }}>Your posts</h4>
              {mine.map((p) => card(p))}
              {mine.length === 0 && <p className="muted empty">You have not posted yet.</p>}

              <h4 style={{ margin: "24px 0 12px" }}>Account</h4>
              <div className="panel">
                <strong>Change password</strong>
                <label className="fld">Current password<input className="inp" type="password" autoComplete="current-password" value={pw.cur} onChange={(e) => setPw({ ...pw, cur: e.target.value })} /></label>
                <label className="fld">New password <small className="muted">(8 characters min.)</small><input className="inp" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
                <button className="new" disabled={!pw.cur || !pw.next} onClick={changePassword}>Update password</button>
              </div>
              <div className="panel">
                <strong>Delete my account</strong>
                <p className="muted small">This permanently removes your profile, posts, messages and connections.</p>
                {delPw === null ? (
                  <button className="mini danger" onClick={() => setDelPw("")}>Delete account...</button>
                ) : (
                  <>
                    <label className="fld">Type your password to confirm<input className="inp" type="password" autoComplete="current-password" value={delPw} onChange={(e) => setDelPw(e.target.value)} /></label>
                    <button className="mini danger" disabled={!delPw} onClick={deleteAccount}>Yes, delete my account</button>{" "}
                    <button className="mini" onClick={() => setDelPw(null)}>Cancel</button>
                  </>
                )}
              </div>
            </>
          )}
        </main>

        <aside className="rail">
          <section>
            <h3>Your connections</h3>
            {conns.map((id) => (
              <button className="row link-row" key={id} onClick={() => openProfile(id)} title="View profile">
                <Avatar u={byId(id)} size={36} />
                <div className="grow"><strong>{byId(id).name}</strong><span className="muted small">{byId(id).detail}</span></div>
              </button>
            ))}
            {conns.length === 0 && <p className="muted small">No connections yet.</p>}
          </section>
          <section>
            <h3>People you may know</h3>
            {suggestions.map((u) => (
              <div className="row" key={u.id}>
                <Avatar u={u} size={36} />
                <div className="grow"><strong>{u.name}</strong><span className="muted small">{ROLES[u.role].label}</span></div>
                <ConnBtn u={u} />
              </div>
            ))}
          </section>
        </aside>
      </div>

      {/* On phones an open chat is full screen: hide the tab bar so it never covers the composer. */}
      <nav className={"tabbar" + (page === "messages" && chat ? " hide" : "")}>
        {nav.map((n) => (
          <button key={n.id} className={page === n.id ? "on" : ""} onClick={() => goPage(n.id)}>
            <span><Icon n={n.icon} s={22} />{n.badge > 0 && <i>{n.badge}</i>}</span>{n.label.replace("My ", "").replace("News ", "")}
          </button>
        ))}
      </nav>
    </div>
  );
}

export default App
