import { redeemInviteCode, listMyApplications } from '../data.js';
import { html, mount, $, toast, friendlyError, setBusy, statusBadge, formatDate, addressOf, ROLE_LABEL } from '../ui.js';

// ---- Invitation code: links a property, or gives PM / Board access ------------------
export function claimView(el, _params, ctx) {
  const hasLots = ctx.state.lots.length > 0;
  const hasAccess = ctx.workspaces().length > 0;
  mount(el, html`
    <section class="narrow">
      <h1>${hasLots ? 'Link another property' : hasAccess ? 'Enter an invitation code' : 'Link your property'}</h1>
      <p class="muted">Enter the invitation code from your HOA mailing to connect your account to your home.
        Property managers and Board members: enter the code you were sent to activate your access.</p>
      <form id="claim" class="card" novalidate>
        <div class="form-error" role="alert" tabindex="-1" hidden></div>
        <label>Invitation code
          <input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="e.g. ABC-1234" required>
        </label>
        <button class="btn btn-primary" type="submit">Link property</button>
      </form>
      <p class="muted small">No code, or it isn't working? Contact your property manager.</p>
      ${hasAccess ? html`<p><a href="${ctx.defaultHome()}">Back</a></p>` : ''}
    </section>`);

  const form = $('#claim', el);
  const err = $('.form-error', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = form.elements.code.value.trim();
    if (!code) {
      err.textContent = 'Enter your invitation code.';
      err.hidden = false;
      return;
    }
    const btn = $('button', form);
    setBusy(btn, true, 'Linking…');
    try {
      const result = await redeemInviteCode(code);
      await ctx.refreshLots();
      if (result?.kind === 'role') {
        toast(`You now have ${ROLE_LABEL[result.role]?.toLowerCase() ?? result.role} access for ${result.subdivision}.`);
        ctx.navigate(result.role === 'board_member' ? '#/board' : '#/pm');
      } else {
        toast('Your property is linked.');
        ctx.navigate('#/');
      }
    } catch (e2) {
      setBusy(btn, false);
      err.textContent = /not recognised|already used/i.test(e2.message)
        ? 'That code wasn\'t recognised or has already been used. Check it and try again.'
        : /expired/i.test(e2.message) ? 'That invitation code has expired. Ask for a new one.'
        : friendlyError(e2);
      err.hidden = false;
      err.focus();
    }
  });
}

// ---- My applications ----------------------------------------------------------------
export async function applicationsView(el, _params, ctx) {
  if (ctx.state.lots.length === 0) return ctx.navigate('#/claim', { replace: true });

  const apps = await listMyApplications(ctx.state.session.user.id);
  const needsReply = apps.filter((a) => a.status === 'info_requested');
  const rejected = apps.filter((a) => a.status === 'rejected');

  mount(el, html`
    <div class="page-head">
      <div>
        <h1>My applications</h1>
        <p class="muted">Requests for changes to ${ctx.state.lots.map(addressOf).join(', ')}</p>
      </div>
      <a class="btn btn-primary" href="#/new">New application</a>
    </div>

    ${needsReply.length ? html`
      <div class="callout callout-warning" role="status">
        <strong>${needsReply.length === 1 ? '1 application needs' : `${needsReply.length} applications need`} your reply.</strong>
        The property manager has questions — open it to respond.
      </div>` : ''}

    ${rejected.length ? html`
      <div class="callout callout-critical" role="status">
        <strong>${rejected.length === 1 ? '1 application was' : `${rejected.length} applications were`} returned to you.</strong>
        The property manager rejected it. Open it to see why, then revise and resubmit, or withdraw it.
      </div>` : ''}

    ${apps.length === 0 ? html`
      <div class="card empty">
        <h2>No applications yet</h2>
        <p class="muted">Planning to paint, add a shed, build a patio or make another exterior change? Start an application and the property manager will review it.</p>
        <a class="btn btn-primary" href="#/new">Start an application</a>
      </div>` : html`
      <ul class="app-list">
        ${apps.map((a) => html`
          <li>
            <a class="card app-row" href="#/app/${a.id}">
              <div class="app-row-main">
                <span class="ref">${a.reference_no}</span>
                <span class="app-title">${a.title}</span>
                <span class="muted small">${a.project_type?.name ? `${a.project_type.name} · ` : ''}${addressOf(a.lot)}</span>
              </div>
              <div class="app-row-side">
                ${statusBadge(a.status)}
                <span class="muted small">${a.submitted_at ? `Submitted ${formatDate(a.submitted_at)}` : `Started ${formatDate(a.created_at)}`}</span>
              </div>
            </a>
          </li>`)}
      </ul>`}`);
}
