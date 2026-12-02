-- ACC Portal: indexes on remaining foreign keys (Supabase performance advisor)
create index if not exists attachments_uploaded_by_idx   on public.application_attachments (uploaded_by);
create index if not exists comments_author_idx           on public.application_comments (author_id);
create index if not exists comments_reply_to_idx         on public.application_comments (reply_to_id);
create index if not exists applications_decided_by_idx   on public.applications (decided_by);
create index if not exists applications_project_type_idx on public.applications (project_type_id);
create index if not exists board_votes_member_idx        on public.board_votes (board_member_id);
create index if not exists documents_uploaded_by_idx     on public.governing_documents (uploaded_by);
create index if not exists ownerships_verified_by_idx    on public.ownerships (verified_by);
create index if not exists project_types_subdivision_idx on public.project_types (subdivision_id);
create index if not exists status_events_actor_idx       on public.status_events (actor_id);
