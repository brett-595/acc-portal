// Property manager and Board screens: queues, the review page (shared, with
// role-specific actions), filed records and the printable decision record.
import {
  listStaffApplications, listBoardApplications, listFiledApplications, getApplicationForReview,
  listAttachments, listComments, listStatusEvents, listNotifications, addComment, updateWorkflow,
  fileApplication, attachmentUrl,
} from '../data.js';
import {
  html, mount, $, $$, toast, friendlyError, setBusy, formatDate, formatDateTime, formatBytes, addressOf,
  STATUS, staffBadge, DECIDED, RECOMMENDATION, confirmDialog, personName,
} from '../ui.js';

const PM_ROLES = ['property_manager', 'admin'];
const OPEN_FOR_PM = ['submitted', 'pm_review', 'info_requested'];
const DECISION_LABEL = { approve: 'Approved', approve_with_conditions: 'Approved with conditions', deny: 'Denied' };

// Session-only memory of which tab / community was open (storage can be unavailable)
const remember = {
  get(key, fallback) { try { return sessionStorage.getItem(key) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { sessionStorage.setItem(key, value); } catch { /* ignore */ } },
};

function communitiesFor(ctx, roles) {
  const seen = new Map();
  for (const m of ctx.state.memberships) {
    if (roles.includes(m.role) && m.subdivision) seen.set(m.subdivision.id, m.subdivision);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function openSigned(getUrl) {
  const w = window.open('', '_blank');
  try {
    const url = await getUrl();
    if (w) w.location = url; else window.location = url;
  } catch (err) {
    w?.close();
    toast(friendlyError(err), 'critical');
  }
}

const daysSince = (iso) => Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);

// ---- Shared queue layout ---------------------------------------------------------------
function queuePage(el, { title, intro, apps, tabs, storageKey, communities, rowHref, rowMeta, emptyText }) {
  let tab = remember.get(`${storageKey}.tab`, tabs[0].key);
  if (!tabs.some((t) => t.key === tab)) tab = tabs[0].key;
  let community = remember.get(`${storageKey}.community`, '');
  if (community && !communities.some((c) => c.id === community)) community = '';
  let search = '';

  mount(el, html`
    <div class="page-head">
      <div>
        <h1>${title}</h1>
        <p class="muted">${intro}</p>
      </div>
      ${communities.length > 1 ? html`
        <label class="inline-field">Community
          <select id="community">
            <option value="">All communities</option>
            ${communities.map((c) => html`<option value="${c.id}" ${c.id === community ? 'selected' : ''}>${c.name}</option>`)}
          </select>
        </label>` : ''}
    </div>
    <div class="tabs" role="tablist" aria-label="Filter applications"></div>
    <div class="toolbar">
      <label class="search"><span class="visually-hidden">Search</span>
        <input type="search" id="search" placeholder="Search reference, address, applicant or project">
      </label>
    </div>
    <div id="list" role="tabpanel"></div>`);

  const tabsEl = $('.tabs', el);
  const listEl = $('#list', el);

  function inCommunity(a) { return !community || a.subdivision_id === community; }
  function matches(a) {
    if (!search) return true;
    const hay = [a.reference_no, a.title, a.applicant_name, a.lot?.street_address, a.lot?.lot_number,
      a.project_type?.name, a.subdivision?.name, a.filing_reference].join(' ').toLowerCase();
    return hay.includes(search);
  }

  function draw() {
    const scoped = apps.filter(inCommunity);
    mount(tabsEl, tabs.map((t) => {
      const n = scoped.filter(t.test).length;
      return html`<button type="button" role="tab" class="tab ${t.key === tab ? 'tab-active' : ''} ${t.urgent && n ? 'tab-urgent' : ''}"
        aria-selected="${t.key === tab ? 'true' : 'false'}" data-tab="${t.key}">${t.label}<span class="count">${n}</span></button>`;
    }));
    const current = tabs.find((t) => t.key === tab);
    const rows = scoped.filter(current.test).filter(matches);
    mount(listEl, rows.length === 0 ? html`
      <div class="card empty"><p class="muted">${search ? 'No applications match your search.' : current.empty ?? emptyText}</p></div>` : html`
      <ul class="app-list">
        ${rows.map((a) => html`
          <li>
            <a class="card app-row" href="${rowHref(a)}">
              <div class="app-row-main">
                <span class="ref">${a.reference_no}${communities.length > 1 ? ` · ${a.subdivision?.name ?? ''}` : ''}</span>
                <span class="app-title">${a.title}</span>
                <span class="muted small">${a.project_type?.name ? `${a.project_type.name} · ` : ''}${addressOf(a.lot)} · ${a.applicant_name}</span>
              </div>
              <div class="app-row-side">
                ${staffBadge(a.status)}
                <span class="muted small">${rowMeta(a)}</span>
              </div>
            </a>
          </li>`)}
      </ul>`);
  }

  tabsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    remember.set(`${storageKey}.tab`, tab);
    draw();
  });
  $('#community', el)?.addEventListener('change', (e) => {
    community = e.target.value;
    remember.set(`${storageKey}.community`, community);
    draw();
  });
  $('#search', el).addEventListener('input', (e) => {
    search = e.target.value.trim().toLowerCase();
    draw();
  });
  draw();
}

// ---- Property manager queue ------------------------------------------------------------
export async function pmQueueView(el, _params, ctx) {
  const communities = communitiesFor(ctx, PM_ROLES);
  const ids = new Set(communities.map((c) => c.id));
  const apps = (await listStaffApplications()).filter((a) => ids.has(a.subdivision_id));

  queuePage(el, {
    title: 'Review queue',
    intro: 'Submitted ACC applications for the communities you manage. Drafts stay private to homeowners until they submit.',
    apps,
    communities,
    storageKey: 'acc.pm',
    rowHref: (a) => `#/pm/app/${a.id}`,
    emptyText: 'Nothing here.',
    tabs: [
      { key: 'review', label: 'To review', urgent: true, test: (a) => ['submitted', 'pm_review'].includes(a.status),
        empty: 'No applications waiting for your review.' },
      { key: 'file', label: 'Ready to file', urgent: true, test: (a) => DECIDED.includes(a.status) && !a.filed_at,
        empty: 'No Board decisions waiting to be filed.' },
      { key: 'waiting', label: 'Waiting on homeowner', test: (a) => a.status === 'info_requested',
        empty: 'No applications waiting on a homeowner reply.' },
      { key: 'board', label: 'With the Board', test: (a) => a.status === 'with_board',
        empty: 'Nothing is with the Board right now.' },
      { key: 'rejected', label: 'Rejected', test: (a) => a.status === 'rejected',
        empty: 'No rejected applications waiting on homeowners.' },
      { key: 'all', label: 'All', test: () => true },
    ],
    rowMeta: (a) => {
      if (DECIDED.includes(a.status)) {
        return a.filed_at ? `Filed ${formatDate(a.filed_at)}` : `Decided ${formatDate(a.decided_at)} · to file`;
      }
      if (a.status === 'with_board') return `Sent to Board ${formatDate(a.forwarded_at)}`;
      if (a.status === 'rejected') return `Rejected ${formatDate(a.rejected_at)}`;
      if (a.status === 'withdrawn') return 'Withdrawn';
      const d = daysSince(a.submitted_at);
      return `Submitted ${formatDate(a.submitted_at)} · ${d === 0 ? 'today' : `${d} day${d === 1 ? '' : 's'} ago`}`;
    },
  });
}

// ---- Board queue -------------------------------------------------------------------------
export async function boardQueueView(el, _params, ctx) {
  const communities = communitiesFor(ctx, ['board_member']);
  const ids = new Set(communities.map((c) => c.id));
  const apps = (await listBoardApplications()).filter((a) => ids.has(a.subdivision_id));
  const title = ctx.state.memberships.find((m) => m.role === 'board_member' && m.board_title)?.board_title;

  queuePage(el, {
    title: 'Board review',
    intro: `Applications the property manager has approved and sent to the Board${title ? `. Signed in as ${title}` : ''}.`,
    apps,
    communities,
    storageKey: 'acc.board',
    rowHref: (a) => `#/board/app/${a.id}`,
    emptyText: 'Nothing here.',
    tabs: [
      { key: 'pending', label: 'Awaiting decision', urgent: true, test: (a) => a.status === 'with_board',
        empty: 'No applications are waiting for a Board decision.' },
      { key: 'decided', label: 'Decided', test: (a) => Boolean(a.decided_at),
        empty: 'The Board hasn\'t decided any applications yet.' },
      { key: 'all', label: 'All', test: () => true },
    ],
    rowMeta: (a) => (a.decided_at
      ? `${DECISION_LABEL[a.final_decision] ?? ''} ${formatDate(a.decided_at)}`
      : a.status === 'with_board'
        ? `PM recommends: ${RECOMMENDATION[a.pm_recommendation] ?? '—'} · sent ${formatDate(a.forwarded_at)}`
        : 'Back with the property manager'),
  });
}

// ---- Review page (PM and Board) -------------------------------------------------------------
const row = (label, value) => (value ? html`<div class="dl-row"><dt>${label}</dt><dd>${value}</dd></div>` : '');

export async function reviewView(el, params, ctx) {
  const mode = ctx.mode; // 'pm' or 'board'
  const me = ctx.state.session.user.id;
  let app = await getApplicationForReview(params.id);

  // Opening a new application moves it to "Under review", which the homeowner sees
  if (mode === 'pm' && app.status === 'submitted' && app.applicant_id !== me) {
    try {
      await updateWorkflow(app.id, { status: 'pm_review' });
      app = await getApplicationForReview(params.id);
    } catch { /* stays "submitted"; actions below still work */ }
  }

  const [files, comments, events, emails] = await Promise.all([
    listAttachments(app.id),
    listComments(app.id),
    listStatusEvents(app.id),
    mode === 'pm' ? listNotifications(app.id).catch(() => []) : [],
  ]);

  const s = app.status;
  const own = app.applicant_id === me;
  const back = mode === 'pm' ? '#/pm' : '#/board';
  const decided = DECIDED.includes(s);
  const records = app.subdivision?.records_location;
  const isLink = records && /^https?:\/\//i.test(records);

  mount(el, html`
    <div class="page-head">
      <div>
        <p class="crumbs"><a href="${back}">← ${mode === 'pm' ? 'Review queue' : 'Board review'}</a></p>
        <h1>${app.title}</h1>
        <p class="muted">${app.reference_no} · ${app.subdivision?.name} · ${addressOf(app.lot)}</p>
      </div>
      <div class="head-actions">
        ${staffBadge(s)}
        ${decided ? html`<a class="btn btn-small btn-secondary" href="#/record/${app.id}">Decision record</a>` : ''}
      </div>
    </div>

    ${actionPanel()}

    <div class="detail-grid">
      <div class="detail-main">
        ${app.pm_recommendation ? html`
          <section class="card recommendation">
            <h2>Property manager recommendation</h2>
            <p><strong>${RECOMMENDATION[app.pm_recommendation]}</strong>${app.forwarded_at ? html` <span class="muted small">· sent to the Board ${formatDate(app.forwarded_at)}</span>` : ''}</p>
            ${app.pm_recommendation_notes ? html`<p class="prewrap">${app.pm_recommendation_notes}</p>` : ''}
          </section>` : ''}

        ${app.decided_at ? html`
          <section class="card decision decision-${app.final_decision === 'deny' ? 'denied' : 'approved'}">
            <h2>Board decision</h2>
            <p><strong>${DECISION_LABEL[app.final_decision]}</strong> on ${formatDate(app.decided_at)}${app.decider ? ` by ${personName(app.decider)}` : ''}</p>
            ${app.decision_conditions ? html`<h3>Conditions</h3><p class="prewrap">${app.decision_conditions}</p>` : ''}
            ${app.decision_reason ? html`<h3>Reason</h3><p class="prewrap">${app.decision_reason}</p>` : ''}
            ${app.ccr_reference ? html`<p class="small muted">CC&amp;R reference: ${app.ccr_reference}</p>` : ''}
          </section>` : ''}

        ${s === 'rejected' ? html`
          <section class="card decision decision-denied">
            <h2>Rejected by the property manager</h2>
            <p class="small muted">${formatDate(app.rejected_at)}${app.rejecter ? ` · ${personName(app.rejecter)}` : ''}</p>
            <p class="prewrap">${app.rejection_reason}</p>
          </section>` : ''}

        <section class="card">
          <h2>Details</h2>
          <dl class="dl">
            ${row('Applicant', [app.applicant_name, app.applicant_email, app.applicant_phone].filter(Boolean).join(' · '))}
            ${row('Property', addressOf(app.lot))}
            ${row('Type of work', app.project_type?.name === 'Other' && app.project_type_other ? `Other: ${app.project_type_other}` : app.project_type?.name)}
            ${row('Scope of work', html`<span class="prewrap">${app.scope_description}</span>`)}
            ${row('Materials', app.materials)}
            ${row('Colours', app.colours)}
            ${row('Dimensions', app.dimensions)}
            ${row('Location on lot', app.location_on_lot)}
            ${row('Contractor', app.contractor_name)}
            ${row('Target start', formatDate(app.target_start_date))}
            ${row('Expected completion', app.est_completion_date && formatDate(app.est_completion_date))}
            ${row('CC&Rs acknowledged', app.acknowledged_ccrs ? 'Yes' : 'No')}
            ${row('Submitted', formatDateTime(app.submitted_at))}
          </dl>
        </section>

        <section class="card">
          <h2>Supporting documents</h2>
          ${files.length === 0 ? html`<p class="muted">No files attached.</p>` : html`
            <ul class="file-list">
              ${files.map((f) => html`
                <li>
                  <button type="button" class="link-btn file-name" data-open="${f.storage_path}">${f.file_name}</button>
                  <span class="muted small">${formatBytes(f.size_bytes)} · ${formatDate(f.created_at)}</span>
                </li>`)}
            </ul>`}
        </section>

        <section class="card">
          <h2>Messages and notes</h2>
          ${comments.length === 0 ? html`<p class="muted">No messages yet.</p>` : html`
            <ol class="thread">
              ${comments.map((c) => html`
                <li class="msg ${c.author_id === me ? 'msg-mine' : ''} ${c.visibility === 'internal' ? 'msg-internal' : ''}">
                  <div class="msg-meta">
                    <strong>${c.author_id === me ? 'You' : (personName(c.author) || 'Unknown')}</strong>
                    ${c.author_id === app.applicant_id ? html`<span class="tag tag-neutral">Homeowner</span>` : ''}
                    ${c.visibility === 'internal' ? html`<span class="tag tag-internal">Internal</span>` : ''}
                    ${c.kind === 'question' ? html`<span class="tag">Question</span>` : ''}
                    ${c.kind === 'answer' ? html`<span class="tag tag-neutral">Answer</span>` : ''}
                    <span class="muted small">${formatDateTime(c.created_at)}</span>
                  </div>
                  <p class="prewrap">${c.body}</p>
                </li>`)}
            </ol>`}
          <form id="note" class="reply" novalidate>
            <label>Add a message
              <textarea name="body" rows="3" required></textarea>
            </label>
            <div class="reply-actions">
              <label class="inline-field">Who can see it
                <select name="visibility">
                  <option value="internal" ${mode === 'board' ? 'selected' : ''}>Internal: property manager and Board only</option>
                  <option value="homeowner" ${mode === 'pm' ? 'selected' : ''}>Homeowner can see it too</option>
                </select>
              </label>
              <button class="btn btn-secondary" type="submit">Post</button>
            </div>
          </form>
        </section>
      </div>

      <aside class="detail-side">
        <section class="card">
          <h2>Progress</h2>
          <ol class="timeline">
            ${events.map((e) => html`
              <li>
                <span class="dot dot-${STATUS[e.to_status]?.tone}"></span>
                <div><strong>${e.to_status === 'draft' ? 'Started' : (e.to_status === 'submitted' && e.from_status === 'rejected' ? 'Resubmitted' : STATUS[e.to_status]?.label)}</strong>
                <span class="muted small">${formatDateTime(e.created_at)}${e.actor ? ` · ${personName(e.actor)}` : ''}</span></div>
              </li>`)}
            ${app.filed_at ? html`
              <li><span class="dot dot-good"></span>
                <div><strong>Filed</strong><span class="muted small">${formatDateTime(app.filed_at)}${app.filer ? ` · ${personName(app.filer)}` : ''}</span></div></li>` : ''}
          </ol>
        </section>
        ${mode === 'pm' ? html`
          <section class="card small">
            <h2>Emails</h2>
            ${emails.length === 0 ? html`<p class="muted">No emails for this application yet.</p>` : html`
              <ul class="email-log">
                ${emails.map((n) => html`
                  <li>
                    <span>${n.subject}</span>
                    <span class="muted">To ${n.recipient_email} · ${
                      { sent: `sent ${formatDateTime(n.sent_at)}`, pending: 'queued', sending: 'sending', failed: 'failed' }[n.status]}</span>
                  </li>`)}
              </ul>
              ${emails.some((n) => n.status === 'pending') ? html`<p class="muted">Queued emails go out once email sending is set up.</p>` : ''}`}
          </section>` : ''}
      </aside>
    </div>`);

  // ---- Action panel by role and status ----------------------------------------------
  function actionPanel() {
    if (own && (mode === 'board' || OPEN_FOR_PM.includes(s))) {
      return html`<div class="callout callout-warning">This is your own application, so you can't review or decide on it. Another ${mode === 'pm' ? 'property manager' : 'Board member'} needs to handle it.</div>`;
    }
    if (mode === 'board') {
      if (s === 'with_board') {
        return html`
          <section class="card action-card">
            <h2>Board decision</h2>
            <p class="muted">The homeowner and the property manager will be emailed the decision as soon as you record it.</p>
            <form id="decide" novalidate>
              <div class="form-error" role="alert" tabindex="-1" hidden></div>
              <fieldset class="choices">
                <legend class="visually-hidden">Decision</legend>
                <label class="choice"><input type="radio" name="decision" value="approved"> <span><strong>Approve</strong></span></label>
                <label class="choice"><input type="radio" name="decision" value="approved_with_conditions"> <span><strong>Approve with conditions</strong></span></label>
                <label class="choice"><input type="radio" name="decision" value="denied"> <span><strong>Deny</strong></span></label>
              </fieldset>
              <label data-for="approved_with_conditions" hidden>Conditions <span class="hint">The homeowner must meet these. They appear in the decision email.</span>
                <textarea name="decision_conditions" rows="3">${app.pm_recommendation === 'approve_with_conditions' ? app.pm_recommendation_notes ?? '' : ''}</textarea>
              </label>
              <label data-for="denied" hidden>Reason for denial <span class="hint">The homeowner will see this.</span>
                <textarea name="decision_reason" rows="3"></textarea>
              </label>
              <label>CC&amp;R reference <span class="optional">(optional)</span>
                <input name="ccr_reference" placeholder="e.g. Article VII, Section 3">
              </label>
              <div class="form-actions">
                <button type="button" class="btn btn-secondary" data-open="sendback">Send back to property manager</button>
                <button type="submit" class="btn btn-primary">Record decision</button>
              </div>
            </form>
            <form id="sendback" class="subform" hidden novalidate>
              <label>What does the property manager need to look at? <span class="hint">Saved as an internal note.</span>
                <textarea name="body" rows="3" required></textarea>
              </label>
              <div class="form-actions">
                <button type="button" class="btn btn-secondary" data-close="sendback">Cancel</button>
                <button type="submit" class="btn btn-primary">Send back</button>
              </div>
            </form>
          </section>`;
      }
      if (app.decided_at) return '';
      return html`<div class="callout callout-info">This application is back with the property manager.</div>`;
    }

    // Property manager
    if (OPEN_FOR_PM.includes(s)) {
      return html`
        <section class="card action-card">
          <h2>Your review</h2>
          <p class="muted">${s === 'info_requested'
            ? 'You\'ve asked the homeowner for more information. You can still approve or reject it now, or ask another question.'
            : 'Approve it and send it to the Board, ask the homeowner for more information, or reject it and return it to the homeowner.'}</p>
          <div class="action-buttons">
            <button type="button" class="btn btn-primary" data-open="approve">Approve &amp; send to Board</button>
            <button type="button" class="btn btn-secondary" data-open="info">Ask for more information</button>
            <button type="button" class="btn btn-ghost-danger" data-open="reject">Reject</button>
          </div>

          <form id="approve" class="subform" hidden novalidate>
            <h3>Send to the Board</h3>
            <fieldset class="choices">
              <legend class="visually-hidden">Recommendation</legend>
              <label class="choice"><input type="radio" name="rec" value="approve" checked> <span><strong>Approve</strong></span></label>
              <label class="choice"><input type="radio" name="rec" value="approve_with_conditions"> <span><strong>Approve with conditions</strong></span></label>
            </fieldset>
            <label>Notes for the Board <span class="optional">(optional; suggested conditions if any)</span>
              <textarea name="notes" rows="3"></textarea>
            </label>
            <div class="form-actions">
              <button type="button" class="btn btn-secondary" data-close="approve">Cancel</button>
              <button type="submit" class="btn btn-primary">Send to the Board</button>
            </div>
          </form>

          <form id="info" class="subform" hidden novalidate>
            <h3>Ask the homeowner</h3>
            <label>Your questions <span class="hint">The homeowner is emailed and can reply on their application page.</span>
              <textarea name="body" rows="4" required></textarea>
            </label>
            <div class="form-actions">
              <button type="button" class="btn btn-secondary" data-close="info">Cancel</button>
              <button type="submit" class="btn btn-primary">Send questions</button>
            </div>
          </form>

          <form id="reject" class="subform" hidden novalidate>
            <h3>Reject and return to the homeowner</h3>
            <label>Reason <span class="hint">The homeowner sees this on their application and in the email. They can revise and resubmit.</span>
              <textarea name="reason" rows="4" required></textarea>
            </label>
            <div class="form-actions">
              <button type="button" class="btn btn-secondary" data-close="reject">Cancel</button>
              <button type="submit" class="btn btn-danger">Reject application</button>
            </div>
          </form>
        </section>`;
    }
    if (s === 'with_board') {
      return html`
        <section class="card action-card action-quiet">
          <p>With the Board since ${formatDate(app.forwarded_at)}. You and the homeowner will be emailed when the Board decides.</p>
          <button type="button" class="btn btn-small btn-secondary" data-action="recall">Take back from Board</button>
        </section>`;
    }
    if (decided && !app.filed_at) {
      return html`
        <section class="card action-card action-file">
          <h2>File this application</h2>
          <p class="muted">The Board has decided and the homeowner has been emailed. Save the decision record to ${app.subdivision?.name}'s records, then mark it filed.</p>
          <p class="records-location">${records
            ? html`Records for ${app.subdivision?.name}: ${isLink ? html`<a href="${records}" target="_blank" rel="noopener">${records}</a>` : html`<strong>${records}</strong>`}`
            : html`No records location is set for ${app.subdivision?.name}. <a href="#/team">Set one on the Team page.</a>`}</p>
          <form id="file" novalidate>
            <div class="grid-2">
              <label>Filing reference
                <input name="reference" required placeholder="e.g. folder, file name or document number">
              </label>
              <label>Notes <span class="optional">(optional)</span>
                <input name="notes">
              </label>
            </div>
            <div class="form-actions">
              <a class="btn btn-secondary" href="#/record/${app.id}">Open decision record</a>
              <button type="submit" class="btn btn-primary">Mark as filed</button>
            </div>
          </form>
        </section>`;
    }
    if (app.filed_at) {
      return html`
        <section class="card action-card action-quiet">
          <p>Filed ${formatDate(app.filed_at)}${app.filer ? ` by ${personName(app.filer)}` : ''}: <strong>${app.filing_reference}</strong>${app.filing_notes ? ` · ${app.filing_notes}` : ''}</p>
          ${['approved', 'approved_with_conditions'].includes(s) ? html`
            <button type="button" class="btn btn-small btn-secondary" data-action="complete">Mark work complete</button>` : ''}
        </section>`;
    }
    if (s === 'rejected') {
      return html`<div class="callout callout-info">Returned to the homeowner on ${formatDate(app.rejected_at)}. Waiting for them to revise and resubmit, or withdraw.</div>`;
    }
    if (s === 'withdrawn') return html`<div class="callout callout-info">The homeowner withdrew this application.</div>`;
    return '';
  }

  // ---- Wiring ------------------------------------------------------------------------
  el.addEventListener('click', (e) => {
    const opener = e.target.closest('[data-open]');
    if (opener?.classList.contains('file-name')) {
      openSigned(() => attachmentUrl(opener.dataset.open));
      return;
    }
    if (opener) {
      // Show one action form at a time
      $$('.subform', el).forEach((f) => { f.hidden = f.id !== opener.dataset.open; });
      $(`#${opener.dataset.open}`, el)?.querySelector('textarea, input:not([type=radio])')?.focus();
      return;
    }
    const close = e.target.closest('[data-close]');
    if (close) $(`#${close.dataset.close}`, el).hidden = true;
  });

  async function run(button, busyLabel, work, success) {
    setBusy(button, true, busyLabel);
    try {
      await work();
      toast(success);
      ctx.rerender();
    } catch (err) {
      setBusy(button, false);
      toast(friendlyError(err), 'critical');
    }
  }

  // PM: approve and send to Board
  $('#approve', el)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const rec = f.elements.rec.value;
    const notes = f.elements.notes.value.trim();
    if (rec === 'approve_with_conditions' && !notes) {
      toast('Add the conditions you suggest in the notes.', 'warning');
      return f.elements.notes.focus();
    }
    run(e.submitter, 'Sending…',
      () => updateWorkflow(app.id, { pm_recommendation: rec, pm_recommendation_notes: notes || null, status: 'with_board' }),
      'Approved and sent to the Board. Board members have been emailed.');
  });

  // PM: ask for more information
  $('#info', el)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const body = f.elements.body.value.trim();
    if (!body) return f.elements.body.focus();
    run(e.submitter, 'Sending…', async () => {
      if (s !== 'info_requested') await updateWorkflow(app.id, { status: 'info_requested' });
      await addComment(app.id, me, body, 'question', 'homeowner');
    }, 'Questions sent to the homeowner.');
  });

  // PM: reject
  $('#reject', el)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const reason = f.elements.reason.value.trim();
    if (!reason) return f.elements.reason.focus();
    const button = e.submitter;
    const ok = await confirmDialog({
      title: 'Reject this application?',
      message: 'It goes back to the homeowner with your reason, and they are emailed. They can revise and resubmit it.',
      confirmLabel: 'Reject',
      danger: true,
    });
    if (!ok) return;
    run(button, 'Rejecting…', () => updateWorkflow(app.id, { status: 'rejected', rejection_reason: reason }),
      'Application rejected and returned to the homeowner.');
  });

  // PM: take back from Board
  $('[data-action=recall]', el)?.addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const ok = await confirmDialog({
      title: 'Take this back from the Board?',
      message: 'It returns to your review queue and leaves the Board\'s list until you send it again.',
      confirmLabel: 'Take back',
    });
    if (ok) run(button, 'Working…', () => updateWorkflow(app.id, { status: 'pm_review' }), 'Back in your review queue.');
  });

  // PM: file
  $('#file', el)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const reference = f.elements.reference.value.trim();
    if (!reference) {
      f.elements.reference.setAttribute('aria-invalid', 'true');
      return f.elements.reference.focus();
    }
    run(e.submitter, 'Filing…', () => fileApplication(app.id, { reference, notes: f.elements.notes.value.trim() }),
      'Filed in the community records.');
  });

  // PM: work complete
  $('[data-action=complete]', el)?.addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const ok = await confirmDialog({
      title: 'Mark the work complete?',
      message: 'Use this once the finished work has been checked against the approval.',
      confirmLabel: 'Mark complete',
    });
    if (ok) run(button, 'Saving…', () => updateWorkflow(app.id, { status: 'completed' }), 'Marked complete.');
  });

  // Board: decision
  const decide = $('#decide', el);
  if (decide) {
    const showFields = () => {
      const v = decide.elements.decision.value;
      $$('[data-for]', decide).forEach((n) => { n.hidden = n.dataset.for !== v; });
    };
    decide.addEventListener('change', showFields);
    decide.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('.form-error', decide);
      const decision = decide.elements.decision.value;
      const conditions = decide.elements.decision_conditions.value.trim();
      const reason = decide.elements.decision_reason.value.trim();
      const problem = !decision ? 'Choose a decision.'
        : decision === 'approved_with_conditions' && !conditions ? 'Enter the conditions.'
          : decision === 'denied' && !reason ? 'Enter the reason for the denial.' : '';
      if (problem) {
        err.textContent = problem;
        err.hidden = false;
        return err.focus();
      }
      err.hidden = true;
      const button = e.submitter;
      const ok = await confirmDialog({
        title: `Record "${STATUS[decision].label}"?`,
        message: 'The homeowner and the property manager will be emailed, and the application goes back to the property manager to file. This can\'t be undone.',
        confirmLabel: 'Record decision',
        danger: decision === 'denied',
      });
      if (!ok) return;
      run(button, 'Recording…', () => updateWorkflow(app.id, {
        status: decision,
        decision_conditions: decision === 'approved_with_conditions' ? conditions : null,
        decision_reason: decision === 'denied' ? reason : null,
        ccr_reference: decide.elements.ccr_reference.value.trim() || null,
      }), 'Decision recorded. The homeowner and property manager have been emailed.');
    });
  }

  // Board: send back to PM
  $('#sendback', el)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const body = f.elements.body.value.trim();
    if (!body) return f.elements.body.focus();
    run(e.submitter, 'Sending…', async () => {
      await addComment(app.id, me, body, 'comment', 'internal');
      await updateWorkflow(app.id, { status: 'pm_review' });
    }, 'Sent back to the property manager.');
  });

  // Messages and notes
  $('#note', el).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const body = f.elements.body.value.trim();
    if (!body) return f.elements.body.focus();
    run(e.submitter, 'Posting…', () => addComment(app.id, me, body, 'comment', f.elements.visibility.value), 'Posted.');
  });
}

// ---- Filed records -----------------------------------------------------------------------
export async function recordsView(el, _params, ctx) {
  const communities = communitiesFor(ctx, PM_ROLES);
  const ids = new Set(communities.map((c) => c.id));
  const apps = (await listFiledApplications()).filter((a) => ids.has(a.subdivision_id));
  let community = remember.get('acc.records.community', communities.length === 1 ? communities[0].id : '');
  if (community && !ids.has(community)) community = '';
  let search = '';

  mount(el, html`
    <div class="page-head">
      <div>
        <h1>Records</h1>
        <p class="muted">Applications the Board has decided and you have filed, by community.</p>
      </div>
      ${communities.length > 1 ? html`
        <label class="inline-field">Community
          <select id="community">
            <option value="">All communities</option>
            ${communities.map((c) => html`<option value="${c.id}" ${c.id === community ? 'selected' : ''}>${c.name}</option>`)}
          </select>
        </label>` : ''}
    </div>
    <p id="location" class="records-location"></p>
    <div class="toolbar">
      <label class="search"><span class="visually-hidden">Search</span>
        <input type="search" id="search" placeholder="Search reference, address, applicant or filing reference">
      </label>
    </div>
    <div id="list"></div>`);

  function draw() {
    const c = communities.find((x) => x.id === community);
    const loc = c?.records_location;
    mount($('#location', el), c ? (loc
      ? html`Records location for ${c.name}: ${/^https?:\/\//i.test(loc) ? html`<a href="${loc}" target="_blank" rel="noopener">${loc}</a>` : html`<strong>${loc}</strong>`}`
      : html`No records location is set for ${c.name}. <a href="#/team">Set one on the Team page.</a>`) : '');
    const rows = apps
      .filter((a) => !community || a.subdivision_id === community)
      .filter((a) => !search || [a.reference_no, a.title, a.applicant_name, a.lot?.street_address, a.filing_reference]
        .join(' ').toLowerCase().includes(search));
    mount($('#list', el), rows.length === 0 ? html`
      <div class="card empty"><p class="muted">${search ? 'No records match your search.' : 'Nothing has been filed yet.'}</p></div>` : html`
      <div class="card table-card">
        <table class="table">
          <thead><tr><th>Reference</th><th>Property</th><th>Project</th><th>Decision</th><th>Decided</th><th>Filed</th><th>Filing reference</th></tr></thead>
          <tbody>
            ${rows.map((a) => html`
              <tr>
                <td><a href="#/record/${a.id}">${a.reference_no}</a>${communities.length > 1 && !community ? html`<br><span class="muted small">${a.subdivision?.name}</span>` : ''}</td>
                <td>${addressOf(a.lot)}<br><span class="muted small">${a.applicant_name}</span></td>
                <td>${a.title}</td>
                <td>${DECISION_LABEL[a.final_decision] ?? ''}</td>
                <td>${formatDate(a.decided_at)}</td>
                <td>${formatDate(a.filed_at)}</td>
                <td>${a.filing_reference}</td>
              </tr>`)}
          </tbody>
        </table>
      </div>`);
  }

  $('#community', el)?.addEventListener('change', (e) => {
    community = e.target.value;
    remember.set('acc.records.community', community);
    draw();
  });
  $('#search', el).addEventListener('input', (e) => { search = e.target.value.trim().toLowerCase(); draw(); });
  draw();
}

// ---- Printable decision record -------------------------------------------------------------
export async function recordView(el, params, ctx) {
  const [app, events] = await Promise.all([getApplicationForReview(params.id), listStatusEvents(params.id)]);
  const back = ctx.workspaces().includes('pm') ? `#/pm/app/${app.id}` : `#/board/app/${app.id}`;
  const rec = (label, value) => (value ? html`<tr><th>${label}</th><td>${value}</td></tr>` : '');

  mount(el, html`
    <div class="page-head no-print">
      <div><p class="crumbs"><a href="${back}">← Back to application</a></p></div>
      <div class="head-actions"><button type="button" class="btn btn-primary" id="print">Print or save as PDF</button></div>
    </div>
    <article class="card record">
      <header class="record-head">
        <div>
          <p class="record-kicker">${app.subdivision?.hoa_name || app.subdivision?.name}</p>
          <h1>Architectural Control Committee decision</h1>
          <p class="muted">${app.subdivision?.name}${app.subdivision?.management_company ? ` · managed by ${app.subdivision.management_company}` : ''}</p>
        </div>
        <div class="record-ref"><span>${app.reference_no}</span>${app.decided_at ? html`<strong>${DECISION_LABEL[app.final_decision]}</strong>` : html`<strong>${STATUS[app.status]?.label}</strong>`}</div>
      </header>

      <h2>Application</h2>
      <table class="record-table">
        ${rec('Applicant', [app.applicant_name, app.applicant_email, app.applicant_phone].filter(Boolean).join(' · '))}
        ${rec('Property', [addressOf(app.lot), [app.lot?.city, app.lot?.state, app.lot?.postal_code].filter(Boolean).join(', ')].filter(Boolean).join(', '))}
        ${rec('Project', app.title)}
        ${rec('Type of work', app.project_type?.name === 'Other' && app.project_type_other ? `Other: ${app.project_type_other}` : app.project_type?.name)}
        ${rec('Scope of work', html`<span class="prewrap">${app.scope_description}</span>`)}
        ${rec('Materials', app.materials)}
        ${rec('Colours', app.colours)}
        ${rec('Dimensions', app.dimensions)}
        ${rec('Location on lot', app.location_on_lot)}
        ${rec('Contractor', app.contractor_name)}
        ${rec('Target start', app.target_start_date && formatDate(app.target_start_date))}
        ${rec('Expected completion', app.est_completion_date && formatDate(app.est_completion_date))}
        ${rec('Submitted', formatDate(app.submitted_at))}
      </table>

      <h2>Property manager review</h2>
      <table class="record-table">
        ${rec('Recommendation', RECOMMENDATION[app.pm_recommendation] ?? '—')}
        ${rec('Notes', app.pm_recommendation_notes && html`<span class="prewrap">${app.pm_recommendation_notes}</span>`)}
        ${rec('Sent to the Board', app.forwarded_at && formatDate(app.forwarded_at))}
      </table>

      <h2>Board decision</h2>
      <table class="record-table">
        ${rec('Decision', DECISION_LABEL[app.final_decision] ?? 'Not yet decided')}
        ${rec('Decided', app.decided_at && `${formatDate(app.decided_at)}${app.decider ? ` by ${personName(app.decider)}` : ''}`)}
        ${rec('Conditions', app.decision_conditions && html`<span class="prewrap">${app.decision_conditions}</span>`)}
        ${rec('Reason', app.decision_reason && html`<span class="prewrap">${app.decision_reason}</span>`)}
        ${rec('CC&R reference', app.ccr_reference)}
      </table>

      ${app.filed_at ? html`
        <h2>Filing</h2>
        <table class="record-table">
          ${rec('Filed', `${formatDate(app.filed_at)}${app.filer ? ` by ${personName(app.filer)}` : ''}`)}
          ${rec('Filing reference', app.filing_reference)}
          ${rec('Notes', app.filing_notes)}
        </table>` : ''}

      <h2>History</h2>
      <table class="record-table">
        ${events.map((e) => rec(formatDateTime(e.created_at),
          `${e.to_status === 'draft' ? 'Started' : STATUS[e.to_status]?.label}${e.actor ? ` · ${personName(e.actor)}` : ''}`))}
      </table>
      <p class="muted small record-foot">Generated from the ACC Portal on ${formatDateTime(new Date().toISOString())}.</p>
    </article>`);

  $('#print', el).addEventListener('click', () => window.print());
}
