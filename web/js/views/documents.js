import { listDocuments, documentUrl } from '../data.js';
import { html, mount, toast, friendlyError, formatDate } from '../ui.js';

const TYPE_LABEL = {
  ccr: 'CC&Rs',
  bylaws: 'By-laws',
  design_guidelines: 'Design guidelines',
  colour_palette: 'Approved colours',
  form: 'Forms',
  other: 'Other documents',
};

export async function documentsView(el, _params, ctx) {
  if (ctx.state.lots.length === 0) return ctx.navigate('#/claim', { replace: true });
  const docs = await listDocuments();
  const groups = Object.keys(TYPE_LABEL)
    .map((type) => [type, docs.filter((d) => d.doc_type === type)])
    .filter(([, list]) => list.length);

  mount(el, html`
    <div class="page-head">
      <div>
        <h1>Governing documents</h1>
        <p class="muted">The current CC&amp;Rs, By-laws and design guidelines for your community. Check them before planning exterior changes.</p>
      </div>
    </div>
    ${docs.length === 0 ? html`
      <div class="card empty">
        <h2>No documents yet</h2>
        <p class="muted">The property manager hasn't uploaded the governing documents yet. Contact them if you need a copy.</p>
      </div>` : groups.map(([type, list]) => html`
      <section class="card">
        <h2>${TYPE_LABEL[type]}</h2>
        <ul class="doc-list">
          ${list.map((d) => html`
            <li>
              <button type="button" class="link-btn" data-path="${d.storage_path}">${d.title}</button>
              <span class="muted small">Version ${d.version} · effective ${formatDate(d.effective_date)}</span>
            </li>`)}
        </ul>
      </section>`)}`);

  el.addEventListener('click', async (e) => {
    const path = e.target.dataset?.path;
    if (!path) return;
    const w = window.open('', '_blank');
    try {
      const url = await documentUrl(path);
      if (w) w.location = url; else window.location = url;
    } catch (err) {
      w?.close();
      toast(friendlyError(err), 'critical');
    }
  });
}
