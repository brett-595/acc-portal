// ACC Portal: routing, session and page layout for homeowners, the property
// manager and the Board. Every permission is enforced by the database; the
// routes below only decide which screens to offer.
import { supabase, arrivedForRecovery } from './supabase.js';
import { getProfile, getMyLots, getMemberships } from './data.js';
import { html, mount, $, friendlyError } from './ui.js';
import { loginView, registerView, forgotView, resetView } from './views/auth.js';
import { claimView, applicationsView } from './views/home.js';
import { formView } from './views/form.js';
import { detailView } from './views/detail.js';
import { documentsView } from './views/documents.js';
import { pmQueueView, boardQueueView, reviewView, recordsView, recordView } from './views/staff.js';
import { teamView } from './views/team.js';

const state = {
  session: null, profile: null, lots: [], memberships: [],
  recovering: arrivedForRecovery, notice: null,
};
let booted = false;

const ID = '(?<id>[0-9a-f-]{36})';
// [pattern, view, access, title, workspace]
//   access: 'public' = signed-out only, 'auth' = signed-in
//   workspace: which role's screens these are (null = any signed-in user)
const routes = [
  [/^\/login$/, loginView, 'public', 'Sign in', null],
  [/^\/register$/, registerView, 'public', 'Create account', null],
  [/^\/forgot$/, forgotView, 'public', 'Reset password', null],
  [/^\/reset$/, resetView, 'auth', 'New password', null],
  [/^\/claim$/, claimView, 'auth', 'Invitation code', null],
  [/^\/$/, applicationsView, 'auth', 'My applications', 'homeowner'],
  [/^\/new$/, formView, 'auth', 'New application', 'homeowner'],
  [new RegExp(`^/app/${ID}/edit$`), formView, 'auth', 'Edit application', 'homeowner'],
  [new RegExp(`^/app/${ID}$`), detailView, 'auth', 'Application', 'homeowner'],
  [/^\/documents$/, documentsView, 'auth', 'Documents', 'homeowner'],
  [/^\/pm$/, pmQueueView, 'auth', 'Review queue', 'pm'],
  [new RegExp(`^/pm/app/${ID}$`), reviewView, 'auth', 'Review application', 'pm'],
  [/^\/records$/, recordsView, 'auth', 'Records', 'pm'],
  [/^\/team$/, teamView, 'auth', 'Team', 'pm'],
  [/^\/board$/, boardQueueView, 'auth', 'Board review', 'board'],
  [new RegExp(`^/board/app/${ID}$`), reviewView, 'auth', 'Board review', 'board'],
  [new RegExp(`^/record/${ID}$`), recordView, 'auth', 'Decision record', 'staff_or_board'],
];

const WORKSPACES = {
  homeowner: { label: 'Homeowner', home: '#/' },
  pm: { label: 'Property manager', home: '#/pm' },
  board: { label: 'Board', home: '#/board' },
};

// Which screens this user can use, from their roles
function workspaces() {
  const roles = new Set(state.memberships.map((m) => m.role));
  const out = [];
  if (roles.has('property_manager') || roles.has('admin')) out.push('pm');
  if (roles.has('board_member')) out.push('board');
  if (roles.has('homeowner') || state.lots.length) out.push('homeowner');
  return out;
}

function hasWorkspace(ws) {
  const mine = workspaces();
  if (ws === 'staff_or_board') return mine.includes('pm') || mine.includes('board');
  return mine.includes(ws);
}

function defaultHome() {
  const mine = workspaces();
  return mine.length ? WORKSPACES[mine[0]].home : '#/claim';
}

function workspaceOf(path) {
  if (/^\/(pm|records|team)(\/|$)/.test(path)) return 'pm';
  if (/^\/board(\/|$)/.test(path)) return 'board';
  if (/^\/record\//.test(path)) return workspaces().includes('pm') ? 'pm' : 'board';
  if (path === '/claim' || path === '/reset') return null;
  return 'homeowner';
}

function navigate(hash, { replace = false } = {}) {
  if (replace) {
    history.replaceState(null, '', hash);
    render();
  } else if (window.location.hash === hash) {
    render();
  } else {
    window.location.hash = hash;
  }
}

async function loadUser() {
  if (!state.session) {
    state.profile = null;
    state.lots = [];
    state.memberships = [];
    return;
  }
  const uid = state.session.user.id;
  const [profile, lots, memberships] = await Promise.all([
    getProfile(uid).catch(() => null),
    getMyLots(uid).catch(() => []),
    getMemberships(uid).catch(() => []),
  ]);
  state.profile = profile;
  state.lots = lots;
  state.memberships = memberships;
}

async function refreshLots() {
  const uid = state.session.user.id;
  [state.lots, state.memberships] = await Promise.all([getMyLots(uid), getMemberships(uid)]);
}

function renderHeader(path) {
  const header = $('#site-header');
  const signedIn = Boolean(state.session);
  const ws = workspaceOf(path);
  const mine = signedIn ? workspaces() : [];
  const link = (href, label, match) =>
    html`<a href="${href}" ${match ? 'aria-current="page"' : ''}>${label}</a>`;

  let nav = '';
  if (ws === 'homeowner' && state.lots.length) {
    nav = html`
      ${link('#/', 'My applications', path === '/' || path.startsWith('/app'))}
      ${link('#/new', 'New application', path === '/new')}
      ${link('#/documents', 'Documents', path === '/documents')}`;
  } else if (ws === 'pm') {
    nav = html`
      ${link('#/pm', 'Review queue', path.startsWith('/pm'))}
      ${link('#/records', 'Records', path === '/records' || path.startsWith('/record/'))}
      ${link('#/team', 'Team', path === '/team')}`;
  } else if (ws === 'board') {
    nav = html`${link('#/board', 'Board review', path.startsWith('/board') || path.startsWith('/record/'))}`;
  }

  const boardTitle = state.memberships.find((m) => m.role === 'board_member' && m.board_title)?.board_title;

  mount(header, html`
    <div class="header-inner">
      <a class="brand" href="${signedIn ? defaultHome() : '#/login'}"><span class="brand-mark" aria-hidden="true">ACC</span> ${signedIn && ws && ws !== 'homeowner' ? `${WORKSPACES[ws].label} Portal` : 'Homeowner Portal'}</a>
      ${signedIn ? html`
        <nav aria-label="Main">${nav}</nav>
        <div class="user">
          ${mine.length > 1 ? html`
            <label class="ws-switch"><span class="visually-hidden">Switch view</span>
              <select id="ws-switch">
                ${mine.map((w) => html`<option value="${w}" ${w === ws ? 'selected' : ''}>${WORKSPACES[w].label} view</option>`)}
              </select>
            </label>` : ''}
          <span class="user-name">${state.profile?.full_name || state.profile?.username || state.session.user.email}${ws === 'board' && boardTitle ? ` · ${boardTitle}` : ''}</span>
          <button class="btn btn-small btn-secondary" id="sign-out">Sign out</button>
        </div>` : ''}
    </div>`);
  $('#sign-out')?.addEventListener('click', async () => {
    await supabase.auth.signOut();
  });
  $('#ws-switch')?.addEventListener('change', (e) => navigate(WORKSPACES[e.target.value].home));
}

function currentPath() {
  const h = window.location.hash;
  // Ignore auth tokens or errors that Supabase appends to the URL
  if (!h || h.startsWith('#access_token') || h.startsWith('#error') || h.includes('type=recovery')) return '/';
  return h.replace(/^#/, '') || '/';
}

let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const path = currentPath();

  if (state.recovering && state.session && path !== '/reset') return navigate('#/reset', { replace: true });

  let match = null;
  for (const [pattern, view, access, title, ws] of routes) {
    const m = path.match(pattern);
    if (m) { match = { view, access, title, ws, params: m.groups ?? {} }; break; }
  }
  if (!match) return navigate(state.session ? defaultHome() : '#/login', { replace: true });
  if (match.access === 'auth' && !state.session) return navigate('#/login', { replace: true });
  if (match.access === 'public' && state.session) return navigate(defaultHome(), { replace: true });

  // A signed-in user without this role goes to their own start page. Homeowner
  // screens send a user with no linked property to the invitation-code page.
  if (state.session && match.ws && !hasWorkspace(match.ws)) {
    const home = defaultHome();
    if (home !== `#${path}`) return navigate(home, { replace: true });
  }

  renderHeader(path);
  const ws = workspaceOf(path);
  document.title = `${match.title} · ACC ${ws && ws !== 'homeowner' ? `${WORKSPACES[ws].label} ` : 'Homeowner '}Portal`;

  // Fresh container each time so listeners never pile up
  const main = $('#main');
  const view = document.createElement('div');
  view.className = 'view';
  view.innerHTML = '<p class="loading" role="status">Loading…</p>';
  main.replaceChildren(view);

  if (state.notice) {
    const note = document.createElement('div');
    note.className = 'callout callout-warning';
    note.setAttribute('role', 'alert');
    note.textContent = state.notice;
    main.prepend(note);
    state.notice = null;
  }

  const ctx = {
    state, navigate, refreshLots, rerender: render,
    mode: match.ws === 'board' ? 'board' : 'pm',
    workspaces, defaultHome,
  };
  try {
    await match.view(view, match.params, ctx);
    if (seq === renderSeq) {
      main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  } catch (err) {
    if (seq !== renderSeq) return;
    console.error(err);
    mount(view, html`
      <div class="card empty">
        <h1>Something went wrong</h1>
        <p>${/0 rows|multiple \(or no\) rows/i.test(err.message) ? 'We couldn\'t find that application, or you don\'t have access to it.' : friendlyError(err)}</p>
        <a class="btn btn-secondary" href="${defaultHome()}">Back to start</a>
      </div>`);
  }
}

// ---- Start-up -----------------------------------------------------------------
supabase.auth.onAuthStateChange((event, session) => {
  const wasSignedIn = Boolean(state.session);
  state.session = session;
  if (event === 'PASSWORD_RECOVERY') state.recovering = true;
  if (event === 'SIGNED_OUT') state.recovering = false;
  if (event === 'USER_UPDATED' && state.recovering) state.recovering = false;

  // Only re-render when sign-in state actually flips; token refreshes are silent.
  if (booted && wasSignedIn !== Boolean(session)) {
    setTimeout(async () => {
      await loadUser();
      navigate(session ? (state.recovering ? '#/reset' : defaultHome()) : '#/login', { replace: true });
    }, 0);
  }
});

(async () => {
  // An expired or already-used email link comes back with an error in the URL
  const linkError = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('error_description');
  if (linkError) {
    state.notice = `That email link didn't work (${linkError}). Sign in, or request a new link.`;
    history.replaceState(null, '', '#/login');
  }
  const { data } = await supabase.auth.getSession();
  state.session = data.session;
  await loadUser();
  booted = true;
  if (window.location.hash.startsWith('#access_token') || window.location.hash.includes('type=')) {
    history.replaceState(null, '', state.recovering ? '#/reset' : defaultHome());
  }
  window.addEventListener('hashchange', render);
  render();
})();
