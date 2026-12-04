// Small rendering helpers: an escaping html`` template tag, formatting, toasts, dialogs.

class Raw {
  constructor(s) { this.s = s; }
}
export const raw = (s) => new Raw(s);

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderValue(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(renderValue).join('');
  return esc(v);
}

// Every interpolated value is escaped unless it is itself html`` or raw().
export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += renderValue(values[i]);
  });
  return raw(out);
}

export function mount(el, content) {
  el.innerHTML = renderValue(content);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---- Formatting -------------------------------------------------------------
export function formatDate(value) {
  if (!value) return '—';
  // Plain dates (YYYY-MM-DD) are shown as-is in local terms, not shifted by time zone.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00') : new Date(value);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export const addressOf = (lot) =>
  lot ? `${lot.street_address}${lot.lot_number ? ` (Lot ${lot.lot_number})` : ''}` : '—';

// ---- Application status ------------------------------------------------------
export const STATUS = {
  draft:                    { label: 'Draft',                     tone: 'neutral', help: 'Not yet sent. You can keep editing.' },
  submitted:                { label: 'Submitted',                 tone: 'info',    help: 'Waiting for the property manager to review.' },
  info_requested:           { label: 'More information needed',   tone: 'warning', help: 'The property manager has questions. Reply below.' },
  rejected:                 { label: 'Rejected',                  tone: 'critical',help: 'The property manager returned your application. See the reason below, then revise and resubmit it, or withdraw it.' },
  pm_review:                { label: 'Under review',              tone: 'info',    help: 'The property manager is reviewing your application.' },
  with_board:               { label: 'With the Board',            tone: 'info',    help: 'The Board is reviewing your application for a final decision.' },
  approved:                 { label: 'Approved',                  tone: 'good',    help: 'Your project is approved.' },
  approved_with_conditions: { label: 'Approved with conditions',  tone: 'good',    help: 'Your project is approved, subject to the conditions below.' },
  denied:                   { label: 'Denied',                    tone: 'critical',help: 'Your application was not approved. See the reason below.' },
  withdrawn:                { label: 'Withdrawn',                 tone: 'neutral', help: 'You withdrew this application.' },
  completed:                { label: 'Completed',                 tone: 'good',    help: 'The work is complete and has been checked.' },
};

export const statusBadge = (status) =>
  html`<span class="badge badge-${STATUS[status]?.tone ?? 'neutral'}">${STATUS[status]?.label ?? status}</span>`;

export const canEdit = (status) => ['draft', 'info_requested', 'rejected'].includes(status);
export const canWithdraw = (status) => ['draft', 'submitted', 'pm_review', 'info_requested', 'with_board', 'rejected'].includes(status);

// How the same statuses read to the property manager and the Board
export const STAFF_STATUS = {
  submitted: 'New',
  pm_review: 'In review',
  info_requested: 'Waiting on homeowner',
  rejected: 'Rejected (with homeowner)',
  with_board: 'With the Board',
};
export const staffBadge = (status) =>
  html`<span class="badge badge-${STATUS[status]?.tone ?? 'neutral'}">${STAFF_STATUS[status] ?? STATUS[status]?.label ?? status}</span>`;

export const DECIDED = ['approved', 'approved_with_conditions', 'denied', 'completed'];

export const RECOMMENDATION = {
  approve: 'Approve',
  approve_with_conditions: 'Approve with conditions',
  deny: 'Deny',
};

export const ROLE_LABEL = {
  homeowner: 'Homeowner',
  property_manager: 'Property manager',
  board_member: 'Board member',
  admin: 'Administrator',
};

export const personName = (p) => p?.full_name || p?.username || '';

// ---- Toasts -------------------------------------------------------------------
export function toast(message, tone = 'good') {
  const host = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${tone}`;
  el.setAttribute('role', tone === 'critical' ? 'alert' : 'status');
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.classList.add('toast-out'), 4500);
  setTimeout(() => el.remove(), 5000);
}

// ---- Confirm dialog -------------------------------------------------------------
export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    mount(dlg, html`
      <form method="dialog">
        <h2>${title}</h2>
        <p>${message}</p>
        <div class="actions">
          <button value="cancel" class="btn btn-secondary">Cancel</button>
          <button value="ok" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${confirmLabel}</button>
        </div>
      </form>`);
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    dlg.showModal();
  });
}

// ---- Errors -------------------------------------------------------------------
// Turn database / auth errors into something a homeowner can act on.
export function friendlyError(err) {
  const msg = err?.message || String(err);
  if (/Invalid login credentials/i.test(msg)) return 'That email and password don\'t match. Check them and try again.';
  if (/Email not confirmed/i.test(msg)) return 'Please confirm your email address first — check your inbox for the link.';
  if (/User already registered/i.test(msg)) return 'An account with that email already exists. Try signing in or resetting your password.';
  if (/row-level security/i.test(msg)) return 'You don\'t have permission to do that.';
  if (/Failed to fetch|NetworkError/i.test(msg)) return 'Can\'t reach the server. Check your connection and try again.';
  return msg;
}

export function setBusy(button, busy, busyLabel = 'Working…') {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = busyLabel;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}
