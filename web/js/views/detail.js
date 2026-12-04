import {
  getApplication, listAttachments, listComments, listStatusEvents, addComment, setStatus, attachmentUrl,
} from '../data.js';
import {
  html, mount, $, toast, friendlyError, setBusy, statusBadge, formatDate, formatDateTime, formatBytes, addressOf,
  STATUS, canEdit, canWithdraw, confirmDialog,
} from '../ui.js';

const CLOSED = ['draft', 'withdrawn', 'completed'];

// Open a signed URL in a new tab without tripping popup blockers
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

const row = (label, value) => (value ? html`<div class="dl-row"><dt>${label}</dt><dd>${value}</dd></div>` : '');

export async function detailView(el, params, ctx) {
  const me = ctx.state.session.user.id;
  const [app, files, comments, events] = await Promise.all([
    getApplication(params.id),
    listAttachments(params.id),
    listComments(params.id),
    listStatusEvents(params.id),
  ]);
  const s = app.status;
  const replyKind = s === 'info_requested' ? 'answer' : 'comment';

  mount(el, html`
    <div class="page-head">
      <div>
        <p class="crumbs"><a href="#/">← My applications</a></p>
        <h1>${app.title}</h1>
        <p class="muted">${app.reference_no} · ${addressOf(app.lot)}</p>
      </div>
      <div class="head-actions">
        ${canEdit(s) ? html`<a class="btn ${s === 'info_requested' ? 'btn-secondary' : 'btn-primary'}" href="#/app/${app.id}/edit">${{ draft: 'Continue editing', rejected: 'Revise and resubmit' }[s] ?? 'Update details'}</a>` : ''}
        ${canWithdraw(s) ? html`<button class="btn btn-ghost-danger" data-action="withdraw">${s === 'draft' ? 'Discard draft' : 'Withdraw'}</button>` : ''}
      </div>
    </div>

    <div class="status-panel card status-${STATUS[s]?.tone}">
      <div>${statusBadge(s)}</div>
      <p>${STATUS[s]?.help}</p>
      ${s === 'draft' ? html`<p class="small muted">Drafts are private: the property manager can't see them until you submit.</p>` : ''}
    </div>

    ${s === 'rejected' && app.rejection_reason ? html`
      <section class="card decision decision-denied">
        <h2>Returned by the property manager</h2>
        <p class="small muted">Rejected on ${formatDate(app.rejected_at)}</p>
        <h3>Reason</h3>
        <p class="prewrap">${app.rejection_reason}</p>
        <p class="small">Update your application to address this, then resubmit it. Or withdraw it if you no longer plan the work.</p>
      </section>` : ''}

    ${['approved', 'approved_with_conditions', 'denied', 'completed'].includes(s) && app.decided_at ? html`
      <section class="card decision decision-${s === 'denied' ? 'denied' : 'approved'}">
        <h2>Board decision</h2>
        <p><strong>${STATUS[s === 'completed' ? (app.final_decision === 'approve' ? 'approved' : 'approved_with_conditions') : s].label}</strong> on ${formatDate(app.decided_at)}</p>
        ${app.decision_conditions ? html`<h3>Conditions</h3><p class="prewrap">${app.decision_conditions}</p>` : ''}
        ${app.decision_reason ? html`<h3>Reason</h3><p class="prewrap">${app.decision_reason}</p>` : ''}
        ${app.ccr_reference ? html`<p class="small muted">CC&amp;R reference: ${app.ccr_reference}</p>` : ''}
      </section>` : ''}

    <div class="detail-grid">
      <div class="detail-main">
        <section class="card">
          <h2>Messages</h2>
          ${comments.length === 0 ? html`<p class="muted">No messages yet. If the property manager has questions, they'll appear here.</p>` : html`
            <ol class="thread">
              ${comments.map((c) => html`
                <li class="msg ${c.author_id === me ? 'msg-mine' : ''}">
                  <div class="msg-meta">
                    <strong>${c.author_id === me ? 'You' : (c.author?.full_name || c.author?.username || 'Property manager')}</strong>
                    ${c.kind === 'question' ? html`<span class="tag">Question</span>` : ''}
                    <span class="muted small">${formatDateTime(c.created_at)}</span>
                  </div>
                  <p class="prewrap">${c.body}</p>
                </li>`)}
            </ol>`}
          ${!CLOSED.includes(s) ? html`
            <form id="reply" class="reply" novalidate>
              <label>${s === 'info_requested' ? 'Your answer' : 'Send a message'}
                <textarea name="body" rows="3" required placeholder="${s === 'info_requested' ? 'Answer the questions above. You can also update details or add files.' : 'Write a message to the property manager'}"></textarea>
              </label>
              <button class="btn btn-primary" type="submit">${s === 'info_requested' ? 'Send answer' : 'Send message'}</button>
            </form>` : ''}
        </section>

        <section class="card">
          <h2>Details</h2>
          <dl class="dl">
            ${row('Type of work', app.project_type?.name === 'Other' && app.project_type_other ? `Other: ${app.project_type_other}` : app.project_type?.name)}
            ${row('Scope of work', html`<span class="prewrap">${app.scope_description}</span>`)}
            ${row('Materials', app.materials)}
            ${row('Colours', app.colours)}
            ${row('Dimensions', app.dimensions)}
            ${row('Location on lot', app.location_on_lot)}
            ${row('Contractor', app.contractor_name)}
            ${row('Target start', formatDate(app.target_start_date))}
            ${row('Expected completion', app.est_completion_date && formatDate(app.est_completion_date))}
            ${row('Contact', [app.applicant_name, app.applicant_email, app.applicant_phone].filter(Boolean).join(' · '))}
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
      </div>

      <aside class="detail-side">
        <section class="card">
          <h2>Progress</h2>
          <ol class="timeline">
            ${events.map((e) => html`
              <li>
                <span class="dot dot-${STATUS[e.to_status]?.tone}"></span>
                <div><strong>${e.to_status === 'draft' ? 'Started' : STATUS[e.to_status]?.label}</strong>
                <span class="muted small">${formatDateTime(e.created_at)}</span></div>
              </li>`)}
          </ol>
        </section>
        <section class="card small">
          <h2>What happens next</h2>
          <ol class="steps">
            <li>The property manager checks your application and may ask questions.</li>
            <li>They either return it to you with a reason, or approve it and send it to the Board.</li>
            <li>The Board makes the final decision. You'll get an email, and it will appear on this page.</li>
          </ol>
        </section>
      </aside>
    </div>`);

  // Open attachments
  el.addEventListener('click', (e) => {
    const path = e.target.dataset?.open;
    if (path) openSigned(() => attachmentUrl(path));
  });

  // Reply / answer
  $('#reply', el)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = form.elements.body.value.trim();
    if (!body) return form.elements.body.focus();
    const btn = $('button', form);
    setBusy(btn, true, 'Sending…');
    try {
      await addComment(app.id, me, body, replyKind);
      toast(replyKind === 'answer' ? 'Answer sent. Your application is back with the property manager.' : 'Message sent.');
      ctx.rerender();
    } catch (err) {
      setBusy(btn, false);
      toast(friendlyError(err), 'critical');
    }
  });

  // Withdraw
  $('[data-action=withdraw]', el)?.addEventListener('click', async (e) => {
    const draft = s === 'draft';
    const ok = await confirmDialog({
      title: draft ? 'Discard this draft?' : 'Withdraw this application?',
      message: draft
        ? 'The draft will be closed and kept on record as withdrawn. You can start a new application at any time.'
        : 'The property manager and Board will stop reviewing it. This can\'t be undone — you would need to submit a new application.',
      confirmLabel: draft ? 'Discard draft' : 'Withdraw',
      danger: true,
    });
    if (!ok) return;
    const btn = e.currentTarget;
    setBusy(btn, true, 'Withdrawing…');
    try {
      await setStatus(app.id, 'withdrawn');
      toast(draft ? 'Draft discarded.' : 'Application withdrawn.');
      ctx.rerender();
    } catch (err) {
      setBusy(btn, false);
      toast(friendlyError(err), 'critical');
    }
  });
}
