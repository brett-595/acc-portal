// All reads and writes to Supabase live here, so screens stay simple.
import { supabase } from './supabase.js';

const ATTACHMENTS_BUCKET = 'application-attachments';
const DOCUMENTS_BUCKET = 'governing-documents';

function check({ data, error }) {
  if (error) throw error;
  return data;
}

// ---- Account ---------------------------------------------------------------
export async function usernameAvailable(username) {
  return check(await supabase.rpc('username_available', { p_username: username }));
}

export async function getProfile(userId) {
  return check(await supabase.from('profiles').select('*').eq('id', userId).single());
}

export async function claimLot(code) {
  return check(await supabase.rpc('claim_lot', { p_invite_code: code }));
}

// Lots the signed-in homeowner currently owns and has verified
export async function getMyLots(userId) {
  const rows = check(
    await supabase
      .from('ownerships')
      .select('id, lot:lots(id, subdivision_id, lot_number, street_address, city, state, postal_code)')
      .eq('user_id', userId)
      .is('end_date', null)
      .not('verified_at', 'is', null)
  );
  return rows.map((r) => r.lot).filter(Boolean);
}

export async function getProjectTypes() {
  return check(
    await supabase.from('project_types').select('id, name, subdivision_id').eq('is_active', true).order('sort_order')
  );
}

// ---- Applications -------------------------------------------------------------
const LIST_FIELDS =
  'id, reference_no, title, status, created_at, submitted_at, decided_at, lot:lots(street_address, lot_number), project_type:project_types(name)';

export async function listMyApplications(userId) {
  return check(
    await supabase.from('applications').select(LIST_FIELDS).eq('applicant_id', userId).order('created_at', { ascending: false })
  );
}

export async function getApplication(id) {
  return check(
    await supabase
      .from('applications')
      .select('*, lot:lots(id, street_address, lot_number, city, state, postal_code), project_type:project_types(name)')
      .eq('id', id)
      .single()
  );
}

// Fields a homeowner may write; everything else is set by the database.
const EDITABLE = [
  'lot_id', 'applicant_name', 'applicant_email', 'applicant_phone', 'project_type_id', 'project_type_other',
  'title', 'scope_description', 'materials', 'colours', 'dimensions', 'location_on_lot', 'contractor_name',
  'target_start_date', 'est_completion_date', 'acknowledged_ccrs',
];

function pickEditable(values) {
  const out = {};
  for (const k of EDITABLE) if (k in values) out[k] = values[k] === '' ? null : values[k];
  return out;
}

export async function createApplication(values, { subdivisionId, applicantId }) {
  return check(
    await supabase
      .from('applications')
      .insert({ ...pickEditable(values), subdivision_id: subdivisionId, applicant_id: applicantId })
      .select('id, reference_no, status')
      .single()
  );
}

export async function updateApplication(id, values) {
  return check(
    await supabase.from('applications').update(pickEditable(values)).eq('id', id).select('id, reference_no, status').single()
  );
}

export async function setStatus(id, status) {
  return check(await supabase.from('applications').update({ status }).eq('id', id).select('id, status').single());
}

// ---- Attachments ----------------------------------------------------------------
export async function listAttachments(applicationId) {
  return check(
    await supabase
      .from('application_attachments')
      .select('id, file_name, mime_type, size_bytes, storage_path, created_at, uploaded_by')
      .eq('application_id', applicationId)
      .order('created_at')
  );
}

const safeName = (name) => name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);

export async function uploadAttachment(applicationId, file, uploadedBy) {
  const path = `${applicationId}/${crypto.randomUUID()}-${safeName(file.name)}`;
  check(await supabase.storage.from(ATTACHMENTS_BUCKET).upload(path, file, { contentType: file.type, upsert: false }));
  return check(
    await supabase
      .from('application_attachments')
      .insert({
        application_id: applicationId,
        storage_path: path,
        file_name: file.name,
        mime_type: file.type,
        size_bytes: file.size,
        uploaded_by: uploadedBy,
      })
      .select('id')
      .single()
  );
}

export async function deleteAttachment(attachment) {
  check(await supabase.from('application_attachments').delete().eq('id', attachment.id));
  await supabase.storage.from(ATTACHMENTS_BUCKET).remove([attachment.storage_path]);
}

export async function attachmentUrl(path) {
  return check(await supabase.storage.from(ATTACHMENTS_BUCKET).createSignedUrl(path, 300)).signedUrl;
}

// ---- Messages and history --------------------------------------------------------
export async function listComments(applicationId) {
  return check(
    await supabase
      .from('application_comments')
      .select('id, kind, body, created_at, author_id, author:profiles(full_name, username)')
      .eq('application_id', applicationId)
      .order('created_at')
  );
}

export async function addComment(applicationId, authorId, body, kind) {
  return check(
    await supabase
      .from('application_comments')
      .insert({ application_id: applicationId, author_id: authorId, body, kind })
      .select('id')
      .single()
  );
}

export async function listStatusEvents(applicationId) {
  return check(
    await supabase
      .from('status_events')
      .select('id, from_status, to_status, created_at')
      .eq('application_id', applicationId)
      .order('created_at')
  );
}

// ---- Governing documents ------------------------------------------------------------
export async function listDocuments() {
  return check(
    await supabase
      .from('governing_documents')
      .select('id, doc_type, title, version, effective_date, file_name, storage_path')
      .eq('is_current', true)
      .order('doc_type')
      .order('title')
  );
}

export async function documentUrl(path) {
  return check(await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUrl(path, 300)).signedUrl;
}
