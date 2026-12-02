-- ACC Portal: role helpers and workflow rules enforced in the database
-- The UI should follow these rules too, but the database is the backstop:
-- a homeowner cannot record a Board decision even by calling the API directly.

-- ---------------------------------------------------------------------------
-- Role helpers (security definer so RLS policies can call them without recursion)
-- ---------------------------------------------------------------------------
create or replace function public.has_role(p_subdivision uuid, p_roles public.app_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.subdivision_id = p_subdivision
      and m.user_id = (select auth.uid())
      and m.role = any (p_roles)
  );
$$;

create or replace function public.is_member(p_subdivision uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.subdivision_id = p_subdivision
      and m.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_staff(p_subdivision uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_role(p_subdivision, array['property_manager', 'admin']::public.app_role[]);
$$;

create or replace function public.owns_lot(p_lot uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.ownerships o
    where o.lot_id = p_lot
      and o.user_id = (select auth.uid())
      and o.end_date is null
      and o.verified_at is not null
  );
$$;

-- Applicant sees their own; PM/admin see all in the subdivision;
-- Board members see only applications that have been forwarded to them.
create or replace function public.can_view_application(p_application uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.applications a
    where a.id = p_application
      and (
        a.applicant_id = (select auth.uid())
        or public.is_staff(a.subdivision_id)
        or (public.has_role(a.subdivision_id, array['board_member']::public.app_role[])
            and a.forwarded_at is not null)
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- New auth user -> profile
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username text;
begin
  v_username := nullif(trim(new.raw_user_meta_data ->> 'username'), '');
  if v_username is null then
    v_username := left(regexp_replace(split_part(new.email, '@', 1), '[^A-Za-z0-9_.-]', '', 'g'), 24)
                  || '_' || left(replace(new.id::text, '-', ''), 6);
  end if;

  insert into public.profiles (id, username, full_name, email, phone)
  values (
    new.id,
    v_username,
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    new.email,
    nullif(trim(new.raw_user_meta_data ->> 'phone'), '')
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Homeowner claims a lot with the invitation code mailed to them
-- ---------------------------------------------------------------------------
create or replace function public.claim_lot(p_invite_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ownership public.ownerships%rowtype;
  v_subdivision uuid;
begin
  if v_uid is null then
    raise exception 'You must be signed in to claim a lot';
  end if;

  select * into v_ownership
  from public.ownerships
  where invite_code = upper(trim(p_invite_code))
    and end_date is null
    and user_id is null
  for update;

  if not found then
    raise exception 'Invitation code not recognised or already used';
  end if;

  update public.ownerships
     set user_id = v_uid, verified_at = now(), invite_code = null
   where id = v_ownership.id;

  select l.subdivision_id into v_subdivision from public.lots l where l.id = v_ownership.lot_id;

  insert into public.memberships (subdivision_id, user_id, role)
  values (v_subdivision, v_uid, 'homeowner')
  on conflict (subdivision_id, user_id) do nothing;

  return v_ownership.lot_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Applications: reference number and insert rules
-- ---------------------------------------------------------------------------
create or replace function public.applications_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_lot_subdivision uuid;
begin
  new.reference_no := 'ACC-' || to_char(now(), 'YYYY') || '-'
                      || lpad(nextval('public.application_ref_seq')::text, 4, '0');

  select subdivision_id into v_lot_subdivision from public.lots where id = new.lot_id;
  if v_lot_subdivision is distinct from new.subdivision_id then
    raise exception 'Lot does not belong to this subdivision';
  end if;

  if auth.uid() is not null then
    new.applicant_id := auth.uid();
    new.status := 'draft';
    new.pm_recommendation := null;
    new.pm_recommendation_notes := null;
    new.final_decision := null;
    new.decision_conditions := null;
    new.decision_reason := null;
    new.ccr_reference := null;
    new.decided_by := null;
    new.submitted_at := null;
    new.forwarded_at := null;
    new.decided_at := null;
    new.withdrawn_at := null;
    new.completed_at := null;
  end if;
  return new;
end;
$$;

create trigger applications_before_insert
  before insert on public.applications
  for each row execute function public.applications_before_insert();

-- ---------------------------------------------------------------------------
-- Applications: who may change what, and which status moves are allowed
--
--   draft            -> submitted, withdrawn                     (homeowner)
--   submitted        -> pm_review, info_requested                (PM)
--   pm_review        -> info_requested, with_board               (PM)
--   info_requested   -> pm_review                                (homeowner reply or PM)
--   with_board       -> approved, approved_with_conditions,
--                       denied                                   (Board)
--   with_board       -> pm_review                                (Board or PM sends back)
--   submitted / pm_review / info_requested / with_board
--                    -> withdrawn                                (homeowner)
--   approved / approved_with_conditions -> completed             (PM)
-- ---------------------------------------------------------------------------
create or replace function public.applications_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_is_applicant boolean;
  v_is_staff boolean;
  v_is_board boolean;
  v_move text;
begin
  -- Service role and migrations (no signed-in user) are trusted.
  if v_actor is null then
    return new;
  end if;

  v_is_applicant := old.applicant_id = v_actor;
  v_is_staff := public.is_staff(old.subdivision_id);
  v_is_board := public.has_role(old.subdivision_id, array['board_member']::public.app_role[]);

  -- Fields that never change after creation
  if new.reference_no <> old.reference_no
     or new.subdivision_id <> old.subdivision_id
     or new.applicant_id <> old.applicant_id
     or new.created_at <> old.created_at then
    raise exception 'Reference, subdivision, applicant and created date cannot be changed';
  end if;

  -- Homeowner content: editable only by the applicant while draft or answering questions
  if (new.lot_id, new.applicant_name, new.applicant_email, new.applicant_phone,
      new.project_type_id, new.project_type_other, new.title, new.scope_description,
      new.materials, new.colours, new.dimensions, new.location_on_lot, new.contractor_name,
      new.target_start_date, new.est_completion_date, new.acknowledged_ccrs)
     is distinct from
     (old.lot_id, old.applicant_name, old.applicant_email, old.applicant_phone,
      old.project_type_id, old.project_type_other, old.title, old.scope_description,
      old.materials, old.colours, old.dimensions, old.location_on_lot, old.contractor_name,
      old.target_start_date, old.est_completion_date, old.acknowledged_ccrs) then
    if not (v_is_applicant and old.status in ('draft', 'info_requested')) then
      raise exception 'Application details can only be edited by the homeowner while in draft or when information is requested';
    end if;
    if new.lot_id <> old.lot_id and (old.status <> 'draft' or not public.owns_lot(new.lot_id)) then
      raise exception 'Lot can only be changed while in draft, to a lot you own';
    end if;
  end if;

  -- PM recommendation: PM/admin only, before the Board decides
  if (new.pm_recommendation, new.pm_recommendation_notes)
     is distinct from (old.pm_recommendation, old.pm_recommendation_notes) then
    if not v_is_staff or old.status not in ('submitted', 'pm_review', 'info_requested') then
      raise exception 'Only the property manager can set the recommendation, before it goes to the Board';
    end if;
  end if;

  -- Decision fields and system timestamps are set below, never directly
  new.final_decision := old.final_decision;
  new.decided_by := old.decided_by;
  new.submitted_at := old.submitted_at;
  new.forwarded_at := old.forwarded_at;
  new.decided_at := old.decided_at;
  new.withdrawn_at := old.withdrawn_at;
  new.completed_at := old.completed_at;

  if (new.decision_conditions, new.decision_reason, new.ccr_reference)
     is distinct from (old.decision_conditions, old.decision_reason, old.ccr_reference)
     and not (old.status = 'with_board'
              and new.status in ('approved', 'approved_with_conditions', 'denied')) then
    raise exception 'Decision conditions and reasons are recorded with the Board decision';
  end if;

  if new.status = old.status then
    return new;
  end if;

  v_move := old.status::text || '>' || new.status::text;

  case
    when v_move = 'draft>submitted' then
      if not v_is_applicant then raise exception 'Only the applicant can submit'; end if;
      if not new.acknowledged_ccrs then raise exception 'Please confirm you have read the CC&Rs before submitting'; end if;
      if new.target_start_date is null then raise exception 'A target start date is required'; end if;
      if not public.owns_lot(new.lot_id) then raise exception 'You must be the verified owner of this lot to submit'; end if;
      new.submitted_at := now();

    when v_move in ('submitted>pm_review', 'submitted>info_requested', 'pm_review>info_requested') then
      if not v_is_staff then raise exception 'Only the property manager can review applications'; end if;

    when v_move = 'info_requested>pm_review' then
      if not (v_is_applicant or v_is_staff) then raise exception 'Not permitted'; end if;

    when v_move = 'pm_review>with_board' then
      if not v_is_staff then raise exception 'Only the property manager can forward to the Board'; end if;
      if new.pm_recommendation is null then raise exception 'Add a recommendation before forwarding to the Board'; end if;
      new.forwarded_at := now();

    when v_move = 'with_board>pm_review' then
      if not (v_is_board or v_is_staff) then raise exception 'Not permitted'; end if;

    when v_move in ('with_board>approved', 'with_board>approved_with_conditions', 'with_board>denied') then
      if not v_is_board then raise exception 'Only a Board member can record the final decision'; end if;
      if new.status = 'approved_with_conditions' and coalesce(trim(new.decision_conditions), '') = '' then
        raise exception 'Conditions are required for an approval with conditions';
      end if;
      if new.status = 'denied' and coalesce(trim(new.decision_reason), '') = '' then
        raise exception 'A reason is required for a denial';
      end if;
      new.final_decision := case new.status
                              when 'approved' then 'approve'
                              when 'approved_with_conditions' then 'approve_with_conditions'
                              else 'deny' end::public.decision_type;
      new.decided_by := v_actor;
      new.decided_at := now();

    when v_move in ('draft>withdrawn', 'submitted>withdrawn', 'pm_review>withdrawn',
                    'info_requested>withdrawn', 'with_board>withdrawn') then
      if not v_is_applicant then raise exception 'Only the applicant can withdraw'; end if;
      new.withdrawn_at := now();

    when v_move in ('approved>completed', 'approved_with_conditions>completed') then
      if not v_is_staff then raise exception 'Only the property manager can mark work complete'; end if;
      new.completed_at := now();

    else
      raise exception 'Status cannot move from % to %', old.status, new.status;
  end case;

  return new;
end;
$$;

create trigger applications_before_update
  before update on public.applications
  for each row execute function public.applications_before_update();

-- Status history
create or replace function public.applications_log_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.status_events (application_id, from_status, to_status, actor_id)
    values (new.id, case when tg_op = 'UPDATE' then old.status end, new.status, auth.uid());
  end if;
  return new;
end;
$$;

create trigger applications_log_status
  after insert or update of status on public.applications
  for each row execute function public.applications_log_status();

-- ---------------------------------------------------------------------------
-- Comments: author is always the caller; homeowners only post homeowner-visible
-- comments and answers. A homeowner answer moves an application from
-- info_requested back to pm_review.
-- ---------------------------------------------------------------------------
create or replace function public.comments_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_subdivision uuid;
begin
  if auth.uid() is null then
    return new;
  end if;
  new.author_id := auth.uid();
  new.created_at := now();

  select subdivision_id into v_subdivision from public.applications where id = new.application_id;
  if not (public.is_staff(v_subdivision)
          or public.has_role(v_subdivision, array['board_member']::public.app_role[])) then
    new.visibility := 'homeowner';
    if new.kind = 'question' then
      new.kind := 'comment';
    end if;
  end if;
  return new;
end;
$$;

create trigger comments_before_insert
  before insert on public.application_comments
  for each row execute function public.comments_before_insert();

create or replace function public.comments_after_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.kind = 'answer' then
    update public.applications
       set status = 'pm_review'
     where id = new.application_id
       and status = 'info_requested'
       and applicant_id = new.author_id;
  end if;
  return new;
end;
$$;

create trigger comments_after_insert
  after insert on public.application_comments
  for each row execute function public.comments_after_insert();

-- ---------------------------------------------------------------------------
-- Board votes: only on applications with the Board, voter is always the caller
-- ---------------------------------------------------------------------------
create or replace function public.board_votes_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  new.board_member_id := auth.uid();
  if tg_op = 'UPDATE' and new.application_id <> old.application_id then
    raise exception 'A vote cannot be moved to another application';
  end if;
  if not exists (select 1 from public.applications
                 where id = new.application_id and status = 'with_board') then
    raise exception 'Votes can only be cast while the application is with the Board';
  end if;
  return new;
end;
$$;

create trigger board_votes_before_write
  before insert or update on public.board_votes
  for each row execute function public.board_votes_before_write();

-- Attachments: uploader is always the caller
create or replace function public.attachments_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.uploaded_by := auth.uid();
    new.created_at := now();
  end if;
  return new;
end;
$$;

create trigger attachments_before_insert
  before insert on public.application_attachments
  for each row execute function public.attachments_before_insert();

-- ---------------------------------------------------------------------------
-- Audit log: every insert, update and delete on records that matter
-- ---------------------------------------------------------------------------
create or replace function public.write_audit_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (table_name, record_id, action, actor_id, old_data, new_data)
  values (
    tg_table_name,
    case when tg_op = 'DELETE' then to_jsonb(old) ->> 'id' else to_jsonb(new) ->> 'id' end,
    tg_op,
    auth.uid(),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end
  );
  return coalesce(new, old);
end;
$$;

create trigger audit_subdivisions after insert or update or delete on public.subdivisions for each row execute function public.write_audit_log();
create trigger audit_lots after insert or update or delete on public.lots for each row execute function public.write_audit_log();
create trigger audit_memberships after insert or update or delete on public.memberships for each row execute function public.write_audit_log();
create trigger audit_ownerships after insert or update or delete on public.ownerships for each row execute function public.write_audit_log();
create trigger audit_applications after insert or update or delete on public.applications for each row execute function public.write_audit_log();
create trigger audit_attachments after insert or update or delete on public.application_attachments for each row execute function public.write_audit_log();
create trigger audit_comments after insert or update or delete on public.application_comments for each row execute function public.write_audit_log();
create trigger audit_board_votes after insert or update or delete on public.board_votes for each row execute function public.write_audit_log();
create trigger audit_governing_documents after insert or update or delete on public.governing_documents for each row execute function public.write_audit_log();
