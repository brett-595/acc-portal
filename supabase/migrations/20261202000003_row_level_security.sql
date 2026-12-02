-- ACC Portal: row-level security
-- Homeowners see only their own data; PM/admin see their subdivision;
-- Board members see applications forwarded to them. Nothing is deletable
-- through the API except a homeowner's own attachments on a draft.

-- Anonymous visitors get nothing from the public schema.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

-- ---------------------------------------------------------------------------
-- Extra helpers
-- ---------------------------------------------------------------------------
create or replace function public.lot_subdivision(p_lot uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select subdivision_id from public.lots where id = p_lot;
$$;

create or replace function public.is_any_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.memberships
                 where user_id = (select auth.uid()) and role = 'admin');
$$;

-- A profile is visible to its owner; to PM/admin/Board in a subdivision the
-- person belongs to; and staff/Board profiles are visible to fellow members
-- (so homeowners can see who commented on their application).
create or replace function public.can_see_profile(p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_profile = (select auth.uid())
      or exists (
           select 1 from public.memberships m
           where m.user_id = p_profile
             and (public.has_role(m.subdivision_id, array['property_manager', 'admin', 'board_member']::public.app_role[])
                  or (m.role in ('property_manager', 'board_member', 'admin')
                      and public.is_member(m.subdivision_id)))
         );
$$;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere
-- ---------------------------------------------------------------------------
alter table public.subdivisions            enable row level security;
alter table public.lots                    enable row level security;
alter table public.profiles                enable row level security;
alter table public.memberships             enable row level security;
alter table public.ownerships              enable row level security;
alter table public.project_types           enable row level security;
alter table public.applications            enable row level security;
alter table public.application_attachments enable row level security;
alter table public.application_comments    enable row level security;
alter table public.board_votes             enable row level security;
alter table public.status_events           enable row level security;
alter table public.governing_documents     enable row level security;
alter table public.audit_log               enable row level security;

-- Subdivisions -------------------------------------------------------------
create policy "Members read their subdivision" on public.subdivisions
  for select to authenticated using (public.is_member(id));
create policy "Staff update their subdivision" on public.subdivisions
  for update to authenticated using (public.is_staff(id)) with check (public.is_staff(id));

-- Lots ---------------------------------------------------------------------
create policy "Members read lots" on public.lots
  for select to authenticated using (public.is_member(subdivision_id));
create policy "Staff add lots" on public.lots
  for insert to authenticated with check (public.is_staff(subdivision_id));
create policy "Staff update lots" on public.lots
  for update to authenticated using (public.is_staff(subdivision_id)) with check (public.is_staff(subdivision_id));

-- Profiles -----------------------------------------------------------------
create policy "Read visible profiles" on public.profiles
  for select to authenticated using (public.can_see_profile(id));
create policy "Users update own profile" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Memberships --------------------------------------------------------------
create policy "Read own or managed memberships" on public.memberships
  for select to authenticated using (user_id = (select auth.uid()) or public.is_staff(subdivision_id));
create policy "Admins add any role; PM adds homeowners" on public.memberships
  for insert to authenticated with check (
    public.has_role(subdivision_id, array['admin']::public.app_role[])
    or (role = 'homeowner' and public.is_staff(subdivision_id))
  );
create policy "Admins change roles" on public.memberships
  for update to authenticated
  using (public.has_role(subdivision_id, array['admin']::public.app_role[]))
  with check (public.has_role(subdivision_id, array['admin']::public.app_role[]));
create policy "Admins remove members" on public.memberships
  for delete to authenticated using (public.has_role(subdivision_id, array['admin']::public.app_role[]));

-- Ownerships (homeowner directory) ----------------------------------------
create policy "Owners read own; staff read directory" on public.ownerships
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff(public.lot_subdivision(lot_id)));
create policy "Staff add directory records" on public.ownerships
  for insert to authenticated with check (public.is_staff(public.lot_subdivision(lot_id)));
create policy "Staff update directory records" on public.ownerships
  for update to authenticated
  using (public.is_staff(public.lot_subdivision(lot_id)))
  with check (public.is_staff(public.lot_subdivision(lot_id)));

-- Project types -------------------------------------------------------------
create policy "Read project types" on public.project_types
  for select to authenticated using (subdivision_id is null or public.is_member(subdivision_id));
create policy "Staff add project types" on public.project_types
  for insert to authenticated with check (subdivision_id is not null and public.is_staff(subdivision_id));
create policy "Staff update project types" on public.project_types
  for update to authenticated
  using (subdivision_id is not null and public.is_staff(subdivision_id))
  with check (subdivision_id is not null and public.is_staff(subdivision_id));

-- Applications --------------------------------------------------------------
create policy "Read visible applications" on public.applications
  for select to authenticated using (
    applicant_id = (select auth.uid())
    or public.is_staff(subdivision_id)
    or (forwarded_at is not null
        and public.has_role(subdivision_id, array['board_member']::public.app_role[]))
  );
create policy "Owners create applications for their lot" on public.applications
  for insert to authenticated
  with check (applicant_id = (select auth.uid()) and public.owns_lot(lot_id));
-- Who may change which fields and statuses is enforced by applications_before_update.
create policy "Participants update applications" on public.applications
  for update to authenticated
  using (
    applicant_id = (select auth.uid())
    or public.is_staff(subdivision_id)
    or (forwarded_at is not null
        and public.has_role(subdivision_id, array['board_member']::public.app_role[]))
  )
  with check (true);

-- Attachments ---------------------------------------------------------------
create policy "Read attachments on visible applications" on public.application_attachments
  for select to authenticated using (public.can_view_application(application_id));
create policy "Applicant or staff add attachments" on public.application_attachments
  for insert to authenticated with check (
    exists (
      select 1 from public.applications a
      where a.id = application_id
        and ((a.applicant_id = (select auth.uid()) and a.status in ('draft', 'info_requested'))
             or public.is_staff(a.subdivision_id))
    )
  );
create policy "Applicant removes own attachments from a draft" on public.application_attachments
  for delete to authenticated using (
    uploaded_by = (select auth.uid())
    and exists (select 1 from public.applications a
                where a.id = application_id and a.status = 'draft')
  );

-- Comments ------------------------------------------------------------------
create policy "Read comments" on public.application_comments
  for select to authenticated using (
    public.can_view_application(application_id)
    and (
      visibility = 'homeowner'
      or exists (
        select 1 from public.applications a
        where a.id = application_id
          and public.has_role(a.subdivision_id,
                array['property_manager', 'admin', 'board_member']::public.app_role[])
      )
    )
  );
create policy "Participants add comments" on public.application_comments
  for insert to authenticated
  with check (author_id = (select auth.uid()) and public.can_view_application(application_id));

-- Board votes ---------------------------------------------------------------
create policy "Staff and Board read votes" on public.board_votes
  for select to authenticated using (
    exists (
      select 1 from public.applications a
      where a.id = application_id
        and public.has_role(a.subdivision_id,
              array['property_manager', 'admin', 'board_member']::public.app_role[])
    )
  );
create policy "Board members cast votes" on public.board_votes
  for insert to authenticated with check (
    board_member_id = (select auth.uid())
    and exists (select 1 from public.applications a
                where a.id = application_id
                  and public.has_role(a.subdivision_id, array['board_member']::public.app_role[]))
  );
create policy "Board members change own vote" on public.board_votes
  for update to authenticated
  using (board_member_id = (select auth.uid()))
  with check (board_member_id = (select auth.uid()));

-- Status history -----------------------------------------------------------
create policy "Read status history" on public.status_events
  for select to authenticated using (public.can_view_application(application_id));

-- Governing documents -------------------------------------------------------
create policy "Members read documents" on public.governing_documents
  for select to authenticated using (public.is_member(subdivision_id));
create policy "Staff add documents" on public.governing_documents
  for insert to authenticated with check (public.is_staff(subdivision_id));
create policy "Staff update documents" on public.governing_documents
  for update to authenticated
  using (public.is_staff(subdivision_id)) with check (public.is_staff(subdivision_id));

-- Audit log -----------------------------------------------------------------
create policy "Admins read audit log" on public.audit_log
  for select to authenticated using (public.is_any_admin());

-- Status events and audit log are written only by triggers.
revoke insert, update, delete on public.status_events, public.audit_log from authenticated;

-- ---------------------------------------------------------------------------
-- Function permissions
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;

grant execute on function
  public.has_role(uuid, public.app_role[]),
  public.is_member(uuid),
  public.is_staff(uuid),
  public.owns_lot(uuid),
  public.can_view_application(uuid),
  public.lot_subdivision(uuid),
  public.is_any_admin(),
  public.can_see_profile(uuid),
  public.claim_lot(text)
to authenticated;

-- Trigger functions are never called directly.
revoke execute on function
  public.handle_new_user(),
  public.write_audit_log(),
  public.applications_log_status()
from authenticated;
