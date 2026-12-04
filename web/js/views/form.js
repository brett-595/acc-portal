import {
  getProjectTypes, getProfile, getApplication, listAttachments, createApplication, updateApplication,
  uploadAttachment, deleteAttachment, setStatus,
} from '../data.js';
import { MAX_FILES, MAX_FILE_BYTES, ALLOWED_TYPES } from '../config.js';
import {
  html, mount, $, $$, toast, friendlyError, setBusy, formatBytes, addressOf, canEdit, confirmDialog, statusBadge,
} from '../ui.js';

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time

function fileTypeOf(file) {
  if (ALLOWED_TYPES.includes(file.type)) return file.type;
  const ext = file.name.split('.').pop().toLowerCase();
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }[ext] || null;
}

export async function formView(el, params, ctx) {
  const userId = ctx.state.session.user.id;
  const editing = Boolean(params.id);

  const [types, profile, existing, existingFiles] = await Promise.all([
    getProjectTypes(),
    getProfile(userId),
    editing ? getApplication(params.id) : null,
    editing ? listAttachments(params.id) : [],
  ]);

  if (existing && !canEdit(existing.status)) {
    toast('This application can no longer be edited.', 'warning');
    return ctx.navigate(`#/app/${existing.id}`, { replace: true });
  }
  if (ctx.state.lots.length === 0) return ctx.navigate('#/claim', { replace: true });

  let appId = existing?.id ?? null;
  const status = existing?.status ?? 'draft';
  const answering = status === 'info_requested';
  const revising = status === 'rejected';
  let savedFiles = [...existingFiles];
  let queued = []; // File objects not yet uploaded

  const v = existing ?? {
    lot_id: ctx.state.lots.length === 1 ? ctx.state.lots[0].id : '',
    applicant_name: profile.full_name ?? '',
    applicant_email: profile.email ?? ctx.state.session.user.email ?? '',
    applicant_phone: profile.phone ?? '',
  };
  const otherTypeId = types.find((t) => t.name === 'Other')?.id;

  mount(el, html`
    <div class="page-head">
      <div>
        <p class="crumbs"><a href="${appId ? `#/app/${appId}` : '#/'}">← ${appId ? 'Back to application' : 'My applications'}</a></p>
        <h1>${editing ? (answering ? 'Update your application' : revising ? 'Revise and resubmit' : 'Edit draft') : 'New application'}</h1>
        ${existing ? html`<p class="muted">${existing.reference_no} · ${statusBadge(status)}</p>` : ''}
      </div>
    </div>

    ${answering ? html`
      <div class="callout callout-warning">You can update details and add files while the property manager has questions.
        When you're done, reply to their message on the application page so they know to look again.</div>` : ''}

    ${revising ? html`
      <div class="callout callout-critical">
        <strong>The property manager returned this application.</strong>
        <p class="prewrap" style="margin:.35rem 0 0">${existing.rejection_reason ?? ''}</p>
        <p style="margin:.35rem 0 0">Change what's needed below, then resubmit it for a fresh review.</p>
      </div>` : ''}

    <form id="app-form" class="form" novalidate>
      <div class="form-error" role="alert" tabindex="-1" hidden></div>

      <fieldset class="card">
        <legend>Property</legend>
        ${ctx.state.lots.length === 1 ? html`
          <p class="static-field">${addressOf(existing?.lot ?? ctx.state.lots[0])}</p>
          <input type="hidden" name="lot_id" value="${v.lot_id || ctx.state.lots[0].id}">` : html`
          <label>Which property is this for?
            <select name="lot_id" required ${status !== 'draft' ? 'disabled' : ''}>
              <option value="">Choose a property</option>
              ${ctx.state.lots.map((l) => html`<option value="${l.id}" ${l.id === v.lot_id ? 'selected' : ''}>${addressOf(l)}</option>`)}
            </select>
          </label>`}
      </fieldset>

      <fieldset class="card">
        <legend>Your contact details</legend>
        <div class="grid-2">
          <label class="span-2">Full name <input name="applicant_name" autocomplete="name" value="${v.applicant_name ?? ''}" required></label>
          <label>Email <input name="applicant_email" type="email" autocomplete="email" value="${v.applicant_email ?? ''}"></label>
          <label>Phone <input name="applicant_phone" type="tel" autocomplete="tel" value="${v.applicant_phone ?? ''}"></label>
        </div>
      </fieldset>

      <fieldset class="card">
        <legend>The project</legend>
        <div class="grid-2">
          <label>Type of work
            <select name="project_type_id" required>
              <option value="">Choose one</option>
              ${types.map((t) => html`<option value="${t.id}" ${t.id === v.project_type_id ? 'selected' : ''}>${t.name}</option>`)}
            </select>
          </label>
          <label class="other-type" ${v.project_type_id === otherTypeId && otherTypeId ? '' : 'hidden'}>Describe the type of work
            <input name="project_type_other" value="${v.project_type_other ?? ''}">
          </label>
          <label class="span-2">Short title
            <input name="title" maxlength="120" value="${v.title ?? ''}" placeholder="e.g. Repaint house exterior" required>
          </label>
          <label class="span-2">Scope of work
            <textarea name="scope_description" rows="5" required placeholder="What will be done, and where? Include anything the committee needs to picture the finished result.">${v.scope_description ?? ''}</textarea>
          </label>
          <label>Materials <span class="optional">(optional)</span>
            <input name="materials" value="${v.materials ?? ''}" placeholder="e.g. Cedar siding, asphalt shingles">
          </label>
          <label>Colours <span class="optional">(optional)</span>
            <input name="colours" value="${v.colours ?? ''}" placeholder="Brand and colour name or code">
          </label>
          <label>Dimensions <span class="optional">(optional)</span>
            <input name="dimensions" value="${v.dimensions ?? ''}" placeholder="e.g. 10 ft × 12 ft, 8 ft tall">
          </label>
          <label>Location on lot <span class="optional">(optional)</span>
            <input name="location_on_lot" value="${v.location_on_lot ?? ''}" placeholder="e.g. Back yard, 6 ft from east fence">
          </label>
          <label class="span-2">Contractor <span class="optional">(optional)</span>
            <input name="contractor_name" value="${v.contractor_name ?? ''}" placeholder="Leave blank if you're doing the work yourself">
          </label>
        </div>
      </fieldset>

      <fieldset class="card">
        <legend>Timing</legend>
        <div class="grid-2">
          <label>When would you like to start?
            <input name="target_start_date" type="date" min="${existing ? '' : today()}" value="${v.target_start_date ?? ''}" required>
          </label>
          <label>Expected completion <span class="optional">(optional)</span>
            <input name="est_completion_date" type="date" value="${v.est_completion_date ?? ''}">
          </label>
        </div>
        <p class="hint">Work must not start until the application is approved.</p>
      </fieldset>

      <fieldset class="card">
        <legend>Supporting documents</legend>
        <p class="hint">Photos of the area, plans, product sheets or colour samples. PDF, JPG or PNG, up to ${MAX_FILES} files, ${formatBytes(MAX_FILE_BYTES)} each.</p>
        <label class="dropzone" tabindex="0">
          <input type="file" id="files" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" class="visually-hidden">
          <span class="dropzone-text"><strong>Choose files</strong> or drag them here</span>
          <span class="hint">On a phone you can take a photo directly.</span>
        </label>
        <ul class="file-list" id="file-list" aria-live="polite"></ul>
      </fieldset>

      ${status === 'draft' ? html`
        <fieldset class="card">
          <legend>Before you submit</legend>
          <label class="check">
            <input type="checkbox" name="acknowledged_ccrs" ${v.acknowledged_ccrs ? 'checked' : ''}>
            <span>I have read the <a href="#/documents" target="_blank" rel="noopener">CC&amp;Rs and design guidelines</a>, and I understand work must not begin until this application is approved.</span>
          </label>
        </fieldset>` : ''}

      <div class="form-actions">
        ${status === 'draft' ? html`
          <button type="button" class="btn btn-secondary" data-action="save">Save draft</button>
          <button type="submit" class="btn btn-primary" data-action="submit">Submit application</button>` : revising ? html`
          <button type="button" class="btn btn-secondary" data-action="save">Save changes</button>
          <button type="submit" class="btn btn-primary" data-action="submit">Resubmit application</button>` : html`
          <button type="submit" class="btn btn-primary" data-action="save">Save changes</button>`}
      </div>
    </form>`);

  const form = $('#app-form', el);
  const errBox = $('.form-error', form);
  const fileInput = $('#files', form);
  const fileList = $('#file-list', form);
  const dropzone = $('.dropzone', form);

  // Show the "describe the type" box only for Other
  form.elements.project_type_id.addEventListener('change', (e) => {
    const other = $('.other-type', form);
    other.hidden = e.target.value !== otherTypeId;
  });

  // ---- Files ------------------------------------------------------------------
  function renderFiles() {
    mount(fileList, html`
      ${savedFiles.map((f) => html`
        <li>
          <span class="file-name">${f.file_name}</span>
          <span class="muted small">${formatBytes(f.size_bytes)} · uploaded</span>
          ${status === 'draft' ? html`<button type="button" class="link-btn" data-remove-saved="${f.id}" aria-label="Remove ${f.file_name}">Remove</button>` : ''}
        </li>`)}
      ${queued.map((f, i) => html`
        <li>
          <span class="file-name">${f.name}</span>
          <span class="muted small">${formatBytes(f.size)} · ready to upload</span>
          <button type="button" class="link-btn" data-remove-queued="${i}" aria-label="Remove ${f.name}">Remove</button>
        </li>`)}`);
  }

  function addFiles(list) {
    const problems = [];
    for (const file of list) {
      if (savedFiles.length + queued.length >= MAX_FILES) {
        problems.push(`Only ${MAX_FILES} files are allowed per application.`);
        break;
      }
      if (!fileTypeOf(file)) problems.push(`${file.name}: only PDF, JPG and PNG files can be attached.`);
      else if (file.size > MAX_FILE_BYTES) problems.push(`${file.name} is larger than ${formatBytes(MAX_FILE_BYTES)}.`);
      else if (file.size === 0) problems.push(`${file.name} is empty.`);
      else queued.push(file);
    }
    renderFiles();
    if (problems.length) toast(problems.join(' '), 'warning');
  }

  fileInput.addEventListener('change', () => {
    addFiles([...fileInput.files]);
    fileInput.value = '';
  });
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  ['dragenter', 'dragover'].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.remove('dragging'); }));
  dropzone.addEventListener('drop', (e) => addFiles([...e.dataTransfer.files]));

  fileList.addEventListener('click', async (e) => {
    const q = e.target.dataset.removeQueued;
    const s = e.target.dataset.removeSaved;
    if (q !== undefined) {
      queued.splice(Number(q), 1);
      renderFiles();
    } else if (s) {
      const file = savedFiles.find((f) => f.id === s);
      const ok = await confirmDialog({ title: 'Remove file?', message: `${file.file_name} will be deleted from this draft.`, confirmLabel: 'Remove', danger: true });
      if (!ok) return;
      try {
        await deleteAttachment(file);
        savedFiles = savedFiles.filter((f) => f.id !== s);
        renderFiles();
      } catch (err) { toast(friendlyError(err), 'critical'); }
    }
  });
  renderFiles();

  // ---- Validation ----------------------------------------------------------------
  function values() {
    const fd = new FormData(form);
    const out = Object.fromEntries(fd);
    if (status === 'draft') out.acknowledged_ccrs = form.elements.acknowledged_ccrs.checked;
    else delete out.acknowledged_ccrs;
    if (form.elements.lot_id?.disabled) out.lot_id = existing.lot_id;
    if (out.project_type_id !== otherTypeId) out.project_type_other = '';
    for (const k of Object.keys(out)) if (typeof out[k] === 'string') out[k] = out[k].trim();
    return out;
  }

  function validate(v, forSubmit) {
    const problems = [];
    const need = (name, label) => { if (!v[name]) problems.push([name, `${label} is required.`]); };
    need('lot_id', 'Property');
    need('applicant_name', 'Full name');
    need('title', 'Short title');
    need('scope_description', 'Scope of work');
    if (forSubmit || answering || revising) {
      need('project_type_id', 'Type of work');
      need('target_start_date', 'Start date');
      if (v.project_type_id && v.project_type_id === otherTypeId && !v.project_type_other) {
        problems.push(['project_type_other', 'Describe the type of work.']);
      }
    }
    if (v.applicant_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.applicant_email)) problems.push(['applicant_email', 'Enter a valid email address.']);
    if (forSubmit && v.target_start_date && v.target_start_date < today()) problems.push(['target_start_date', 'The start date can\'t be in the past.']);
    if (v.target_start_date && v.est_completion_date && v.est_completion_date < v.target_start_date) {
      problems.push(['est_completion_date', 'Completion can\'t be before the start date.']);
    }
    if (forSubmit && status === 'draft' && !v.acknowledged_ccrs) problems.push(['acknowledged_ccrs', 'Please confirm you have read the CC&Rs.']);

    $$('[aria-invalid]', form).forEach((n) => n.removeAttribute('aria-invalid'));
    problems.forEach(([name]) => form.elements[name]?.setAttribute('aria-invalid', 'true'));
    if (problems.length) {
      mount(errBox, html`<strong>Please fix the following:</strong><ul>${problems.map(([, m]) => html`<li>${m}</li>`)}</ul>`);
      errBox.hidden = false;
      errBox.focus();
      return false;
    }
    errBox.hidden = true;
    return true;
  }

  // ---- Save / submit ----------------------------------------------------------------
  async function save(submit, button) {
    const v = values();
    if (!validate(v, submit)) return;
    if (submit) {
      const ok = await confirmDialog({
        title: revising ? 'Resubmit application?' : 'Submit application?',
        message: 'Once submitted you won\'t be able to change it unless the property manager asks for more information.',
        confirmLabel: revising ? 'Resubmit' : 'Submit',
      });
      if (!ok) return;
    }
    setBusy(button, true, submit ? 'Submitting…' : 'Saving…');
    try {
      if (!appId) {
        const lot = ctx.state.lots.find((l) => l.id === v.lot_id);
        const created = await createApplication(v, { subdivisionId: lot.subdivision_id, applicantId: userId });
        appId = created.id;
        // Stay on this form, but as an edit, so a retry never creates a duplicate
        history.replaceState(null, '', `#/app/${appId}/edit`);
      } else {
        await updateApplication(appId, v);
      }

      while (queued.length) {
        const file = queued[0];
        const typed = file.type ? file : new File([file], file.name, { type: fileTypeOf(file) });
        await uploadAttachment(appId, typed, userId);
        queued.shift();
      }

      if (submit) {
        await setStatus(appId, 'submitted');
        toast(revising ? 'Application resubmitted.' : 'Application submitted.');
      } else {
        toast(answering ? 'Changes saved.' : 'Draft saved.');
      }
      ctx.navigate(`#/app/${appId}`);
    } catch (err) {
      setBusy(button, false);
      mount(errBox, html`<strong>Something went wrong.</strong> ${friendlyError(err)} ${appId ? 'Your details were saved as a draft; you can try again.' : ''}`);
      errBox.hidden = false;
      errBox.focus();
      renderFiles();
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save(e.submitter?.dataset.action === 'submit', e.submitter);
  });
  $('[data-action=save][type=button]', form)?.addEventListener('click', (e) => save(false, e.currentTarget));
}
