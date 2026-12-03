// ACC Portal — homeowner app: routing, session and page layout.
import { supabase, arrivedForRecovery } from './supabase.js';
import { getProfile, getMyLots } from './data.js';
import { html, mount, $, friendlyError } from './ui.js';
import { loginView, registerView, forgotView, resetView } from './views/auth.js';
import { claimView, applicationsView } from './views/home.js';
import { formView } from './views/form.js';
import { detailView } from './views/detail.js';
import { documentsView } from './views/documents.js';

const state = { session: null, profile: null, lots: [], recovering: arrivedForRecovery, notice: null };
let booted = false;

// [pattern, view, access]  access: 'public' = signed-out only, 'auth' = signed-in, 'any'
const routes = [
  [/^\/login$/, loginView, 'public', 'Sign in'],
  [/^\/register$/, registerView, 'public', 'Create account'],
  [/^\/forgot$/, forgotView, 'public', 'Reset password'],
  [/^\/reset$/, resetView, 'auth', 'New password'],
  [/^\/claim$/, claimView, 'auth', 'Link your property'],
  [/^\/$/, applicationsView, 'auth', 'My applications'],
  [/^\/new$/, formView, 'auth', 'New application'],
  [/^\/app\/(?<id>[0-9a-f-]{36})\/edit$/, formView, 'auth', 'Edit application'],
  [/^\/app\/(?<id>[0-9a-f-]{36})$/, detailView, 'auth', 'Application'],
  [/^\/documents$/, documentsView, 'auth', 'Documents'],
];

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
    return;
  }
  const uid = state.session.user.id;
  const [profile, lots] = await Promise.all([getProfile(uid).catch(() => null), getMyLots(uid).catch(() => [])]);
  state.profile = profile;
  state.lots = lots;
}

async function refreshLots() {
  state.lots = await getMyLots(state.session.user.id);
}

function renderHeader() {
  const header = $('#site-header');
  const signedIn = Boolean(state.session);
  const path = currentPath();
  const link = (href, label, match) =>
    html`<a href="${href}" ${match ? 'aria-current="page"' : ''}>${label}</a>`;
  mount(header, html`
    <div class="header-inner">
      <a class="brand" href="#/"><span class="brand-mark" aria-hidden="true">ACC</span> Homeowner Portal</a>
      ${signedIn ? html`
        <nav aria-label="Main">
          ${state.lots.length ? html`
            ${link('#/', 'My applications', path === '/' || path.startsWith('/app'))}
            ${link('#/new', 'New application', path === '/new')}
            ${link('#/documents', 'Documents', path === '/documents')}` : ''}
        </nav>
        <div class="user">
          <span class="user-name">${state.profile?.full_name || state.profile?.username || state.session.user.email}</span>
          <button class="btn btn-small btn-secondary" id="sign-out">Sign out</button>
        </div>` : ''}
    </div>`);
  $('#sign-out')?.addEventListener('click', async () => {
    await supabase.auth.signOut();
  });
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
  for (const [pattern, view, access, title] of routes) {
    const m = path.match(pattern);
    if (m) { match = { view, access, title, params: m.groups ?? {} }; break; }
  }
  if (!match) return navigate(state.session ? '#/' : '#/login', { replace: true });
  if (match.access === 'auth' && !state.session) return navigate('#/login', { replace: true });
  if (match.access === 'public' && state.session) return navigate('#/', { replace: true });

  renderHeader();
  document.title = `${match.title} · ACC Homeowner Portal`;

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

  const ctx = { state, navigate, refreshLots, rerender: render };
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
        <p>${/0 rows|multiple \(or no\) rows/i.test(err.message) ? 'We couldn\'t find that application.' : friendlyError(err)}</p>
        <a class="btn btn-secondary" href="#/">Back to my applications</a>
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
      navigate(session ? (state.recovering ? '#/reset' : '#/') : '#/login', { replace: true });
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
    history.replaceState(null, '', state.recovering ? '#/reset' : '#/');
  }
  window.addEventListener('hashchange', render);
  render();
})();
