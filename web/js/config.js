// Supabase connection for the ACC Portal.
// The publishable key is designed to be public: what each user can see and do
// is enforced by row-level security in the database, not by hiding this key.
export const SUPABASE_URL = 'https://qvsxbekksedblbxdtzgg.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_wLsxxXJCtSZmfOD3VYqDMw_csBFCv0Y';

// Attachment rules (must match the storage bucket and database limits)
export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
