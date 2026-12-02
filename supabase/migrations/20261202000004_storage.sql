-- ACC Portal: private storage buckets
-- application-attachments/<application_id>/<file>   PDFs and photos for an application
-- governing-documents/<subdivision_id>/<file>      CC&Rs, By-laws, guidelines
-- Both buckets are private; the app serves files through short-lived signed URLs.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('application-attachments', 'application-attachments', false, 15728640,
   array['application/pdf', 'image/jpeg', 'image/png']),
  ('governing-documents', 'governing-documents', false, 52428800,
   array['application/pdf'])
on conflict (id) do nothing;

-- First folder of an object path as a uuid, or null if it isn't one
create or replace function public.path_uuid(p_name text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  return ((storage.foldername(p_name))[1])::uuid;
exception when others then
  return null;
end;
$$;

create or replace function public.can_add_attachment(p_application uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.applications a
    where a.id = p_application
      and ((a.applicant_id = (select auth.uid()) and a.status in ('draft', 'info_requested'))
           or public.is_staff(a.subdivision_id))
  );
$$;

revoke execute on function public.path_uuid(text), public.can_add_attachment(uuid) from public, anon;
grant execute on function public.path_uuid(text), public.can_add_attachment(uuid) to authenticated;

-- Application attachments ---------------------------------------------------
create policy "Read attachments on visible applications" on storage.objects
  for select to authenticated using (
    bucket_id = 'application-attachments'
    and public.can_view_application(public.path_uuid(name))
  );

create policy "Upload attachments to editable applications" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'application-attachments'
    and public.can_add_attachment(public.path_uuid(name))
  );

create policy "Remove own uploads from a draft" on storage.objects
  for delete to authenticated using (
    bucket_id = 'application-attachments'
    and owner_id = (select auth.uid())::text
    and exists (select 1 from public.applications a
                where a.id = public.path_uuid(name) and a.status = 'draft')
  );

-- Governing documents -------------------------------------------------------
create policy "Members read governing documents" on storage.objects
  for select to authenticated using (
    bucket_id = 'governing-documents'
    and public.is_member(public.path_uuid(name))
  );

create policy "Staff upload governing documents" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'governing-documents'
    and public.is_staff(public.path_uuid(name))
  );
