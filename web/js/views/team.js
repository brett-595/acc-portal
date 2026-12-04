// Team: property managers and Board members for a community, invitation codes
// for new accounts, and the community's records location.
import {
  listTeam, listInvitations, createInvitation, revokeInvitation, setBoardTitle, removeMembership,
  updateRecordsLocation,
} from '../data.js';
import {
  html, mount, $, toast, friendlyError, setBusy, formatDate, ROLE_LABEL, confirmDialog, personName,
} from '../ui.js';

const PORTAL_URL = window.location.href.split('#')[0];

export async function teamView(el, _params, ctx) {
  const me = ctx.state.session.user.id;
  const staffOf = ctx.state.memberships.filter((m) => ['property_manager', 'admin'].includes(m.role) && m.subdivision);
  const communities = [...new Map(staffOf.map((m) => [m.subdivision.id, m.subdivision])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));

  let communityId;
  try { communityId = sessionStorage.getItem('acc.team.community'); } catch { /* ignore */ }
  if (!communities.some((c) => c.id === communityId)) communityId = communities[0]?.id;
  const community = communities.find((c) => c.id === communityId);
  const isAdmin = ctx.state.memberships.some((m) => m.role === 'admin' && m.subdivision?.id === communityId);

  const [team, invites] = await Promise.all([listTeam(communityId), listInvitations(communityId)]);
  const board = team.filter((m) => m.role === 'board_member');
  const staff = team.filter((m) => m.role !== 'board_member');

  const memberRow = (m) => html`
    <li class="member">
      <div>
        <span class="member-name"><strong>${personName(m.profile) || 'Unnamed'}</strong>${m.user_id === me ? html` <span class="muted small">(you)</span>` : ''}
          ${m.board_title ? html`<span class="tag tag-title">${m.board_title}</span>` : ''}
          ${m.role !== 'board_member' ? html`<span class="tag tag-neutral">${ROLE_LABEL[m.role]}</span>` : ''}</span>
        <span class="muted small">${[m.profile?.email, m.profile?.phone].filter(Boolean).join(' · ')}</span>
      </div>
      <div class="member-actions">
        ${m.role === 'board_member' ? html`<button type="button" class="link-btn" data-title="${m.id}" data-current="${m.board_title ?? ''}">${m.board_title ? 'Change title' : 'Add title'}</button>` : ''}
        ${m.user_id !== me && (isAdmin || m.role === 'board_member') ? html`<button type="button" class="link-btn link-danger" data-remove="${m.id}" data-name="${personName(m.profile)}" data-role="${ROLE_LABEL[m.role]}">Remove</button>` : ''}
      </div>
    </li>`;

  mount(el, html`
    <div class="page-head">
      <div>
        <h1>Team</h1>
        <p class="muted">Property manager and Board accounts for ${community?.name}. New people get access with an invitation code.</p>
      </div>
      ${communities.length > 1 ? html`
        <label class="inline-field">Community
          <select id="community">
            ${communities.map((c) => html`<option value="${c.id}" ${c.id === communityId ? 'selected' : ''}>${c.name}</option>`)}
          </select>
        </label>` : ''}
    </div>

    <div class="detail-grid">
      <div class="detail-main">
        <section class="card">
          <h2>Board</h2>
          ${board.length === 0 ? html`<p class="muted">No Board members yet. Invite the Chairman or the nominated ACC Board member below.</p>` : html`
            <ul class="member-list">${board.map(memberRow)}</ul>`}
        </section>

        <section class="card">
          <h2>Property management</h2>
          ${staff.length === 0 ? html`<p class="muted">No property managers yet.</p>` : html`
            <ul class="member-list">${staff.map(memberRow)}</ul>`}
        </section>

        <section class="card">
          <h2>Invite someone</h2>
          <form id="invite" novalidate>
            <div class="grid-2">
              <label>Role
                <select name="role">
                  <option value="board_member">Board member</option>
                  ${isAdmin ? html`
                    <option value="property_manager">Property manager</option>
                    <option value="admin">Administrator</option>` : ''}
                </select>
              </label>
              <label data-board-only>Board title <span class="optional">(optional)</span>
                <input name="board_title" list="titles" placeholder="e.g. Chairman">
                <datalist id="titles"><option value="Chairman"><option value="ACC Chair"><option value="ACC Board member"><option value="Secretary"><option value="Treasurer"></datalist>
              </label>
              <label>Their name <span class="optional">(for your reference)</span>
                <input name="invitee_name" autocomplete="off">
              </label>
              <label>Their email <span class="optional">(for your reference)</span>
                <input name="invitee_email" type="email" autocomplete="off">
              </label>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-primary">Create invitation code</button>
            </div>
          </form>
          <div id="new-code" hidden></div>
        </section>

        <section class="card">
          <h2>Open invitations</h2>
          ${invites.length === 0 ? html`<p class="muted">No open invitations.</p>` : html`
            <ul class="member-list">
              ${invites.map((i) => html`
                <li class="member">
                  <div>
                    <strong class="code">${i.code}</strong>
                    <span>${ROLE_LABEL[i.role]}${i.board_title ? ` · ${i.board_title}` : ''}${i.invitee_name ? ` · ${i.invitee_name}` : ''}</span>
                    <span class="muted small">${i.invitee_email ?? ''} Expires ${formatDate(i.expires_at)}</span>
                  </div>
                  <div class="member-actions">
                    <button type="button" class="link-btn" data-copy="${i.code}" data-role="${ROLE_LABEL[i.role]}">Copy instructions</button>
                    <button type="button" class="link-btn link-danger" data-revoke="${i.id}">Cancel</button>
                  </div>
                </li>`)}
            </ul>`}
        </section>
      </div>

      <aside class="detail-side">
        <section class="card">
          <h2>Records location</h2>
          <p class="muted small">Where you file decided applications for ${community?.name}: a link to a shared folder (SharePoint, Google Drive, Dropbox) or a folder path. It's shown when you file.</p>
          <form id="records" novalidate>
            <label><span class="visually-hidden">Records location</span>
              <input name="location" value="${community?.records_location ?? ''}" placeholder="https://… or \\\\server\\ACC\\${community?.name ?? ''}">
            </label>
            <button type="submit" class="btn btn-secondary">Save</button>
          </form>
        </section>
        <section class="card small">
          <h2>How invitations work</h2>
          <ol class="steps">
            <li>Create a code here and send it to the person.</li>
            <li>They create an account at the portal with their own email and password.</li>
            <li>They enter the code, and their access starts straight away.</li>
          </ol>
          <p class="muted">Codes work once and expire after 14 days. A Board member who also owns a home here keeps their homeowner access too.</p>
        </section>
      </aside>
    </div>`);

  const instructions = (code, role) =>
    `You've been invited to the ACC Portal for ${community?.name} as ${role.toLowerCase()}.\n\n` +
    `1. Go to ${PORTAL_URL}#/register and create an account (or sign in if you already have one).\n` +
    `2. When asked for an invitation code, enter: ${code}\n   (Already signed in? Go to ${PORTAL_URL}#/claim)\n\n` +
    'The code works once and expires in 14 days.';

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Instructions copied. Paste them into an email to the person.');
    } catch {
      toast('Couldn\'t copy automatically. Select the text and copy it.', 'warning');
    }
  }

  const form = $('#invite', el);
  const titleField = $('[data-board-only]', form);
  form.elements.role.addEventListener('change', (e) => { titleField.hidden = e.target.value !== 'board_member'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    const role = form.elements.role.value;
    setBusy(btn, true, 'Creating…');
    try {
      const inv = await createInvitation({
        subdivision_id: communityId,
        role,
        board_title: role === 'board_member' ? form.elements.board_title.value.trim() || null : null,
        invitee_name: form.elements.invitee_name.value.trim() || null,
        invitee_email: form.elements.invitee_email.value.trim() || null,
      });
      setBusy(btn, false);
      form.reset();
      titleField.hidden = false;
      const text = instructions(inv.code, ROLE_LABEL[role]);
      const box = $('#new-code', el);
      mount(box, html`
        <div class="new-code">
          <p>Invitation code <strong class="code code-big">${inv.code}</strong></p>
          <textarea readonly rows="7">${text}</textarea>
          <button type="button" class="btn btn-secondary btn-small" id="copy-new">Copy instructions</button>
        </div>`);
      box.hidden = false;
      $('#copy-new', box).addEventListener('click', () => copy(text));
    } catch (err) {
      setBusy(btn, false);
      toast(friendlyError(err), 'critical');
    }
  });

  $('#records', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    setBusy(btn, true, 'Saving…');
    try {
      await updateRecordsLocation(communityId, e.currentTarget.elements.location.value.trim());
      await ctx.refreshLots();
      toast('Records location saved.');
      ctx.rerender();
    } catch (err) {
      setBusy(btn, false);
      toast(friendlyError(err), 'critical');
    }
  });

  $('#community', el)?.addEventListener('change', (e) => {
    try { sessionStorage.setItem('acc.team.community', e.target.value); } catch { /* ignore */ }
    ctx.rerender();
  });

  el.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.dataset.copy) return copy(instructions(t.dataset.copy, t.dataset.role));
    if (t.dataset.revoke) {
      const ok = await confirmDialog({ title: 'Cancel this invitation?', message: 'The code will stop working.', confirmLabel: 'Cancel invitation', danger: true });
      if (!ok) return;
      try { await revokeInvitation(t.dataset.revoke); toast('Invitation cancelled.'); ctx.rerender(); } catch (err) { toast(friendlyError(err), 'critical'); }
    }
    if (t.dataset.title) {
      const title = window.prompt('Board title (for example Chairman). Leave blank to remove.', t.dataset.current);
      if (title === null) return;
      try { await setBoardTitle(t.dataset.title, title); toast('Title saved.'); ctx.rerender(); } catch (err) { toast(friendlyError(err), 'critical'); }
    }
    if (t.dataset.remove) {
      const ok = await confirmDialog({
        title: `Remove ${t.dataset.name || 'this person'}?`,
        message: `They lose their ${t.dataset.role.toLowerCase()} access for ${community?.name}. Their account and any homeowner access stay.`,
        confirmLabel: 'Remove', danger: true,
      });
      if (!ok) return;
      try { await removeMembership(t.dataset.remove); toast('Access removed.'); ctx.rerender(); } catch (err) { toast(friendlyError(err), 'critical'); }
    }
  });
}
