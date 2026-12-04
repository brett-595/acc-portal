-- ACC Portal: property manager and Board workflow
--
--   * Drafts stay private to the homeowner: staff and the Board only see an
--     application once it has been submitted.
--   * The PM can reject an application (with a reason) and return it to the
--     homeowner, who can revise and resubmit it or withdraw it.
--   * The PM can approve an application straight from the queue, which sends it
--     to the Board with the PM's recommendation.
--   * After the Board decides, the PM files the application in the community's
--     records (filed_at / filing_reference).
--   * One person can hold several roles in a community (a Board member is
--     usually also a homeowner), and a Board member can carry a title such as
--     Chairman.
--   * Staff and Board accounts are created with invitation codes.
--   * Every workflow step queues an email in public.notifications; an Edge
--     Function delivers them (see 20261203000003_notification_delivery.sql).

-- ---------------------------------------------------------------------------
-- New columns
-- ---------------------------------------------------------------------------
alter table public.applications
  add column rejection_reason text,
  add column rejected_at      timestamptz,
  add column rejected_by      uuid references public.profiles(id),
  add column filed_at         timestamptz,
  add column filed_by         uuid references public.profiles(id),
  add column filing_reference text,
  add column filing_notes     text;

create index applications_rejected_by_idx on public.applications (rejected_by);
create index applications_filed_by_idx on public.applications (filed_by);
create index applications_to_file_idx on public.applications (subdivision_id)
  where filed_at is null and decided_at is not null;

alter table public.subdivisions add column records_location text;
comment on column public.subdivisions.records_location is
  'Where the property manager files decided ACC applications for this community (a link or folder path)';

-- Several roles per person per community
alter table public.memberships drop constraint if exists memberships_subdivision_id_user_id_key;
alter table public.memberships
  add constraint memberships_subdivision_user_role_key unique (subdivision_id, user_id, role);
alter table public.memberships add column board_title text;
comment on column public.memberships.board_title is 'Shown for Board members, e.g. Chairman';

-- claim_lot referred to the old unique constraint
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
  on conflict (subdivision_id, user_id, role) do nothing;

  return v_ownership.lot_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Visibility: drafts are private to the homeowner
-- ---------------------------------------------------------------------------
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
        or (a.submitted_at is not null and public.is_staff(a.subdivision_id))
        or (a.forwarded_at is not null
            and public.has_role(a.subdivision_id, array['board_member']::public.app_role[]))
      )
  );
$$;

drop policy "Read visible applications" on public.applications;
create policy "Read visible applications" on public.applications
  for select to authenticated using (
    applicant_id = (select auth.uid())
    or (submitted_at is not null and public.is_staff(subdivision_id))
    or (forwarded_at is not null
        and public.has_role(subdivision_id, array['board_member']::public.app_role[]))
  );

drop policy "Participants update applications" on public.applications;
create policy "Participants update applications" on public.applications
  for update to authenticated
  using (
    applicant_id = (select auth.uid())
    or (submitted_at is not null and public.is_staff(subdivision_id))
    or (forwarded_at is not null
        and public.has_role(subdivision_id, array['board_member']::public.app_role[]))
  )
  with check (true);

-- Homeowner may add files while draft, answering questions, or revising a
-- rejected application; staff may add files once it has been submitted.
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
      and ((a.applicant_id = (select auth.uid()) and a.status in ('draft', 'info_requested', 'rejected'))
           or (a.submitted_at is not null and public.is_staff(a.subdivision_id)))
  );
$$;

drop policy "Applicant or staff add attachments" on public.application_attachments;
create policy "Applicant or staff add attachments" on public.application_attachments
  for insert to authenticated with check (public.can_add_attachment(application_id));

-- ---------------------------------------------------------------------------
-- Workflow rules
--
--   draft / rejected  -> submitted                                (homeowner)
--   submitted         -> pm_review, info_requested                (PM)
--   pm_review         -> info_requested                           (PM)
--   info_requested    -> pm_review                                (homeowner reply or PM)
--   submitted / pm_review / info_requested
--                     -> rejected        (reason required)        (PM)
--                     -> with_board      (recommendation required)(PM)
--   with_board        -> approved, approved_with_conditions,
--                        denied                                   (Board)
--   with_board        -> pm_review                                (Board or PM sends back)
--   any open status   -> withdrawn                                (homeowner)
--   approved / approved_with_conditions -> completed              (PM)
--   Board-decided     -> filed (filed_at set, status unchanged)   (PM)
--
-- Nobody reviews or decides their own application.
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

  -- Homeowner content: editable only by the applicant while draft, answering
  -- questions, or revising after a rejection
  if (new.lot_id, new.applicant_name, new.applicant_email, new.applicant_phone,
      new.project_type_id, new.project_type_other, new.title, new.scope_description,
      new.materials, new.colours, new.dimensions, new.location_on_lot, new.contractor_name,
      new.target_start_date, new.est_completion_date, new.acknowledged_ccrs)
     is distinct from
     (old.lot_id, old.applicant_name, old.applicant_email, old.applicant_phone,
      old.project_type_id, old.project_type_other, old.title, old.scope_description,
      old.materials, old.colours, old.dimensions, old.location_on_lot, old.contractor_name,
      old.target_start_date, old.est_completion_date, old.acknowledged_ccrs) then
    if not (v_is_applicant and old.status in ('draft', 'info_requested', 'rejected')) then
      raise exception 'Application details can only be edited by the homeowner while in draft, when information is requested, or after a rejection';
    end if;
    if new.lot_id <> old.lot_id and (old.status <> 'draft' or not public.owns_lot(new.lot_id)) then
      raise exception 'Lot can only be changed while in draft, to a lot you own';
    end if;
  end if;

  -- PM recommendation: PM/admin only, before it goes to the Board
  if (new.pm_recommendation, new.pm_recommendation_notes)
     is distinct from (old.pm_recommendation, old.pm_recommendation_notes) then
    if not v_is_staff or old.status not in ('submitted', 'pm_review', 'info_requested') then
      raise exception 'Only the property manager can set the recommendation, before it goes to the Board';
    end if;
  end if;

  -- System fields are set below, never directly
  new.final_decision := old.final_decision;
  new.decided_by := old.decided_by;
  new.submitted_at := old.submitted_at;
  new.forwarded_at := old.forwarded_at;
  new.decided_at := old.decided_at;
  new.withdrawn_at := old.withdrawn_at;
  new.completed_at := old.completed_at;
  new.rejected_at := old.rejected_at;
  new.rejected_by := old.rejected_by;
  new.filed_by := old.filed_by;

  if (new.decision_conditions, new.decision_reason, new.ccr_reference)
     is distinct from (old.decision_conditions, old.decision_reason, old.ccr_reference)
     and not (old.status = 'with_board'
              and new.status in ('approved', 'approved_with_conditions', 'denied')) then
    raise exception 'Decision conditions and reasons are recorded with the Board decision';
  end if;

  if new.rejection_reason is distinct from old.rejection_reason
     and not (new.status = 'rejected' and old.status <> 'rejected') then
    raise exception 'The rejection reason is recorded when the property manager rejects the application';
  end if;

  -- Filing (PM, after the Board decision). Once filed it stays filed; the
  -- reference and notes can still be corrected.
  if new.filed_at is distinct from old.filed_at then
    if old.filed_at is not null then raise exception 'This application has already been filed'; end if;
    if not v_is_staff then raise exception 'Only the property manager can file applications'; end if;
    if old.status not in ('approved', 'approved_with_conditions', 'denied', 'completed') then
      raise exception 'Only applications with a Board decision can be filed';
    end if;
    new.filed_at := now();
    new.filed_by := v_actor;
  end if;
  if (new.filing_reference, new.filing_notes) is distinct from (old.filing_reference, old.filing_notes)
     and not (v_is_staff and new.filed_at is not null) then
    raise exception 'Filing details are recorded by the property manager when the application is filed';
  end if;

  if new.status = old.status then
    return new;
  end if;

  v_move := old.status::text || '>' || new.status::text;

  case
    when v_move in ('draft>submitted', 'rejected>submitted') then
      if not v_is_applicant then raise exception 'Only the applicant can submit'; end if;
      if not new.acknowledged_ccrs then raise exception 'Please confirm you have read the CC&Rs before submitting'; end if;
      if new.target_start_date is null then raise exception 'A target start date is required'; end if;
      if not public.owns_lot(new.lot_id) then raise exception 'You must be the verified owner of this lot to submit'; end if;
      new.submitted_at := now();
      if old.status = 'rejected' then
        -- A resubmission gets a fresh review
        new.pm_recommendation := null;
        new.pm_recommendation_notes := null;
      end if;

    when v_move in ('submitted>pm_review', 'submitted>info_requested', 'pm_review>info_requested') then
      if not v_is_staff then raise exception 'Only the property manager can review applications'; end if;
      if v_is_applicant then raise exception 'You cannot review your own application'; end if;

    when v_move = 'info_requested>pm_review' then
      if not (v_is_applicant or v_is_staff) then raise exception 'Not permitted'; end if;

    when v_move in ('submitted>rejected', 'pm_review>rejected', 'info_requested>rejected') then
      if not v_is_staff then raise exception 'Only the property manager can reject an application'; end if;
      if v_is_applicant then raise exception 'You cannot review your own application'; end if;
      if coalesce(trim(new.rejection_reason), '') = '' then
        raise exception 'A reason is required to reject an application';
      end if;
      new.rejected_at := now();
      new.rejected_by := v_actor;

    when v_move in ('submitted>with_board', 'pm_review>with_board', 'info_requested>with_board') then
      if not v_is_staff then raise exception 'Only the property manager can forward to the Board'; end if;
      if v_is_applicant then raise exception 'You cannot review your own application'; end if;
      if new.pm_recommendation is null then raise exception 'Add a recommendation before forwarding to the Board'; end if;
      new.forwarded_at := now();

    when v_move = 'with_board>pm_review' then
      if not (v_is_board or v_is_staff) then raise exception 'Not permitted'; end if;

    when v_move in ('with_board>approved', 'with_board>approved_with_conditions', 'with_board>denied') then
      if not v_is_board then raise exception 'Only a Board member can record the final decision'; end if;
      if v_is_applicant then raise exception 'You cannot decide on your own application'; end if;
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
                    'info_requested>withdrawn', 'with_board>withdrawn', 'rejected>withdrawn') then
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

-- ---------------------------------------------------------------------------
-- Email outbox
-- ---------------------------------------------------------------------------
create type public.notification_status as enum ('pending', 'sending', 'sent', 'failed');

create table public.notifications (
  id               bigint generated always as identity primary key,
  application_id   uuid references public.applications(id) on delete cascade,
  subdivision_id   uuid not null references public.subdivisions(id) on delete cascade,
  event            text not null,
  recipient_id     uuid references public.profiles(id) on delete set null,
  recipient_email  text not null,
  subject          text not null,
  body             text not null,
  link_path        text,
  status           public.notification_status not null default 'pending',
  attempts         integer not null default 0,
  locked_at        timestamptz,
  last_error       text,
  sent_at          timestamptz,
  created_at       timestamptz not null default now()
);
create index notifications_pending_idx on public.notifications (id) where status in ('pending', 'sending');
create index notifications_application_idx on public.notifications (application_id, created_at);
create index notifications_subdivision_idx on public.notifications (subdivision_id);
create index notifications_recipient_idx on public.notifications (recipient_id);

alter table public.notifications enable row level security;
revoke all on public.notifications from anon;
revoke insert, update, delete on public.notifications from authenticated;
create policy "Staff read their community's email log" on public.notifications
  for select to authenticated using (public.is_staff(subdivision_id));

-- Settings read only by database functions (no policies = no API access)
create table public.app_settings (
  key   text primary key,
  value text not null
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

-- Ask the Edge Function to deliver pending emails. Never blocks the workflow.
create or replace function public.kick_notification_sender()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
begin
  if not exists (select 1 from public.notifications where status in ('pending', 'sending')) then
    return;
  end if;
  select value into v_url from public.app_settings where key = 'notification_function_url';
  if v_url is null then
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
exception when others then
  raise warning 'Could not start the notification sender: %', sqlerrm;
end;
$$;

-- Used by the Edge Function (service role) to take a batch safely
create or replace function public.claim_notifications(p_limit integer default 25)
returns setof public.notifications
language sql
security definer
set search_path = ''
as $$
  update public.notifications n
     set status = 'sending', attempts = n.attempts + 1, locked_at = now()
   where n.id in (
     select id from public.notifications
      where (status = 'pending' or (status = 'sending' and locked_at < now() - interval '10 minutes'))
        and attempts < 5
      order by id
      limit p_limit
      for update skip locked)
  returning n.*;
$$;

-- Queue one email to every active member holding one of the roles
create or replace function public.notify_roles(
  p_app public.applications, p_roles public.app_role[], p_event text,
  p_subject text, p_body text, p_link text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (application_id, subdivision_id, event, recipient_id, recipient_email, subject, body, link_path)
  select distinct on (lower(p.email))
         p_app.id, p_app.subdivision_id, p_event, p.id, p.email, p_subject, p_body, p_link
    from public.memberships m
    join public.profiles p on p.id = m.user_id
   where m.subdivision_id = p_app.subdivision_id
     and m.role = any (p_roles)
     and p.is_active
     and coalesce(trim(p.email), '') <> ''
   order by lower(p.email);
$$;

create or replace function public.notify_applicant(
  p_app public.applications, p_event text, p_subject text, p_body text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (application_id, subdivision_id, event, recipient_id, recipient_email, subject, body, link_path)
  select p_app.id, p_app.subdivision_id, p_event, p.id,
         coalesce(nullif(trim(p_app.applicant_email), ''), p.email),
         p_subject, p_body, '#/app/' || p_app.id
    from public.profiles p
   where p.id = p_app.applicant_id
     and coalesce(nullif(trim(p_app.applicant_email), ''), p.email) is not null;
$$;

-- Status change side effects: rejection message in the thread, and emails
create or replace function public.applications_after_status_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub text;
  v_addr text;
  v_facts text;
  v_rec text;
  v_decision text;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  select s.name into v_sub from public.subdivisions s where s.id = new.subdivision_id;
  select l.street_address || coalesce(' (Lot ' || l.lot_number || ')', '') into v_addr
    from public.lots l where l.id = new.lot_id;
  v_facts := format(E'Reference: %s\nCommunity: %s\nProperty: %s\nProject: %s\nApplicant: %s',
                    new.reference_no, v_sub, v_addr, new.title, new.applicant_name);

  -- Keep the rejection in the message thread the homeowner sees
  if new.status = 'rejected' then
    insert into public.application_comments (application_id, author_id, visibility, kind, body)
    values (new.id, coalesce(new.rejected_by, auth.uid(), new.applicant_id), 'homeowner', 'comment',
            'Application rejected: ' || new.rejection_reason);
  end if;

  case
    when new.status = 'submitted' then
      perform public.notify_roles(new, array['property_manager']::public.app_role[], 'submitted',
        format('%s ACC application %s: %s',
               case when old.status = 'rejected' then 'Resubmitted' else 'New' end, new.reference_no, new.title),
        format(E'%s\n\n%s\n\nSign in to the ACC Portal to review it.',
               case when old.status = 'rejected'
                    then 'A homeowner has revised and resubmitted an application you rejected.'
                    else 'A homeowner has submitted an Architectural Control Committee application for review.' end,
               v_facts),
        '#/pm/app/' || new.id);

    when new.status = 'info_requested' then
      perform public.notify_applicant(new, 'info_requested',
        format('Questions about your ACC application %s', new.reference_no),
        format(E'The property manager needs more information about your application before it can go further.\n\n%s\n\nSign in to the ACC Portal to read their questions and reply.', v_facts));

    when new.status = 'rejected' then
      perform public.notify_applicant(new, 'rejected',
        format('Your ACC application %s was rejected', new.reference_no),
        format(E'The property manager has rejected your application and returned it to you.\n\nReason:\n%s\n\n%s\n\nYou can update the application and resubmit it, or withdraw it, from the ACC Portal.',
               new.rejection_reason, v_facts));

    when new.status = 'with_board' then
      v_rec := case new.pm_recommendation
                 when 'approve' then 'Approve'
                 when 'approve_with_conditions' then 'Approve with conditions'
                 when 'deny' then 'Deny' end;
      perform public.notify_roles(new, array['board_member']::public.app_role[], 'with_board',
        format('ACC application ready for Board review: %s', new.reference_no),
        format(E'The property manager has reviewed this application and sent it to the Board for a decision.\n\n%s\n\nProperty manager recommendation: %s%s\n\nSign in to the ACC Portal to review it and record the Board decision.',
               v_facts, v_rec,
               coalesce(E'\nNotes: ' || nullif(trim(new.pm_recommendation_notes), ''), '')),
        '#/board/app/' || new.id);

    when new.status in ('approved', 'approved_with_conditions', 'denied') then
      v_decision := case new.status
                      when 'approved' then 'Approved'
                      when 'approved_with_conditions' then 'Approved with conditions'
                      else 'Denied' end;
      perform public.notify_applicant(new, 'decision',
        format('Board decision on your ACC application %s: %s', new.reference_no, v_decision),
        format(E'The Board has made its decision on your application.\n\nDecision: %s%s%s\n\n%s\n\n%s',
               v_decision,
               coalesce(E'\n\nConditions:\n' || nullif(trim(new.decision_conditions), ''), ''),
               coalesce(E'\n\nReason:\n' || nullif(trim(new.decision_reason), ''), ''),
               v_facts,
               case when new.status = 'denied'
                    then 'If you have questions about this decision, contact your property manager.'
                    else 'Please keep this email for your records. Work must follow the approved application and any conditions.' end));
      perform public.notify_roles(new, array['property_manager']::public.app_role[], 'decision',
        format('Board decision on %s: %s (ready to file)', new.reference_no, v_decision),
        format(E'The Board has made its decision and the application is back with you to review and file.\n\nDecision: %s%s%s\n\n%s\n\nThe homeowner has been emailed the decision.',
               v_decision,
               coalesce(E'\n\nConditions:\n' || nullif(trim(new.decision_conditions), ''), ''),
               coalesce(E'\n\nReason:\n' || nullif(trim(new.decision_reason), ''), ''),
               v_facts),
        '#/pm/app/' || new.id);

    when old.status = 'with_board' and new.status = 'pm_review' then
      perform public.notify_roles(new, array['property_manager']::public.app_role[], 'returned_by_board',
        format('Board sent %s back for more review', new.reference_no),
        format(E'The Board has sent this application back to you. Check the internal notes on the application for what they need.\n\n%s', v_facts),
        '#/pm/app/' || new.id);

    else
      null;
  end case;

  perform public.kick_notification_sender();
  return new;
end;
$$;

create trigger applications_after_status_change
  after update of status on public.applications
  for each row execute function public.applications_after_status_change();

-- ---------------------------------------------------------------------------
-- Staff and Board invitation codes
-- ---------------------------------------------------------------------------
create table public.role_invitations (
  id              uuid primary key default gen_random_uuid(),
  subdivision_id  uuid not null references public.subdivisions(id) on delete cascade,
  role            public.app_role not null check (role <> 'homeowner'),
  board_title     text,
  invitee_name    text,
  invitee_email   text,
  code            text not null unique,
  created_by      uuid references public.profiles(id),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '14 days',
  redeemed_by     uuid references public.profiles(id),
  redeemed_at     timestamptz,
  revoked_at      timestamptz
);
create index role_invitations_subdivision_idx on public.role_invitations (subdivision_id);
create index role_invitations_created_by_idx on public.role_invitations (created_by);
create index role_invitations_redeemed_by_idx on public.role_invitations (redeemed_by);

create or replace function public.role_invitations_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_rand text := upper(replace(gen_random_uuid()::text, '-', ''));
begin
  new.code := substr(v_rand, 1, 4) || '-' || substr(v_rand, 5, 4);
  new.created_by := auth.uid();
  new.created_at := now();
  new.redeemed_by := null;
  new.redeemed_at := null;
  new.revoked_at := null;
  if new.expires_at is null or new.expires_at > now() + interval '30 days' or new.expires_at < now() then
    new.expires_at := now() + interval '14 days';
  end if;
  if new.role <> 'board_member' then
    new.board_title := null;
  end if;
  new.board_title := nullif(trim(new.board_title), '');
  return new;
end;
$$;

create trigger role_invitations_before_insert
  before insert on public.role_invitations
  for each row execute function public.role_invitations_before_insert();

create trigger audit_role_invitations after insert or update or delete on public.role_invitations
  for each row execute function public.write_audit_log();

alter table public.role_invitations enable row level security;
revoke all on public.role_invitations from anon;
revoke update, delete on public.role_invitations from authenticated;

create policy "Staff read invitations" on public.role_invitations
  for select to authenticated using (public.is_staff(subdivision_id));
create policy "Admins invite any role; PM invites Board members" on public.role_invitations
  for insert to authenticated with check (
    public.has_role(subdivision_id, array['admin']::public.app_role[])
    or (role = 'board_member' and public.is_staff(subdivision_id))
  );

-- Redeem any invitation code: a homeowner's lot code or a staff/Board code
create or replace function public.redeem_invite_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(trim(p_code));
  v_inv public.role_invitations%rowtype;
  v_lot uuid;
  v_name text;
begin
  if v_uid is null then
    raise exception 'You must be signed in to use an invitation code';
  end if;

  if exists (select 1 from public.ownerships
              where invite_code = v_code and end_date is null and user_id is null) then
    v_lot := public.claim_lot(v_code);
    return jsonb_build_object('kind', 'lot', 'lot_id', v_lot);
  end if;

  select * into v_inv from public.role_invitations where code = v_code for update;
  if not found or v_inv.redeemed_at is not null or v_inv.revoked_at is not null then
    raise exception 'Invitation code not recognised or already used';
  end if;
  if v_inv.expires_at < now() then
    raise exception 'This invitation code has expired. Ask for a new one.';
  end if;

  insert into public.memberships (subdivision_id, user_id, role, board_title)
  values (v_inv.subdivision_id, v_uid, v_inv.role, v_inv.board_title)
  on conflict (subdivision_id, user_id, role)
  do update set board_title = coalesce(excluded.board_title, public.memberships.board_title);

  update public.role_invitations set redeemed_by = v_uid, redeemed_at = now() where id = v_inv.id;

  select name into v_name from public.subdivisions where id = v_inv.subdivision_id;
  return jsonb_build_object('kind', 'role', 'role', v_inv.role, 'subdivision', v_name);
end;
$$;

create or replace function public.revoke_role_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.role_invitations%rowtype;
begin
  select * into v_inv from public.role_invitations where id = p_invitation for update;
  if not found then raise exception 'Invitation not found'; end if;
  if not (public.has_role(v_inv.subdivision_id, array['admin']::public.app_role[])
          or (v_inv.role = 'board_member' and public.is_staff(v_inv.subdivision_id))) then
    raise exception 'You do not have permission to cancel this invitation';
  end if;
  if v_inv.redeemed_at is not null then raise exception 'This invitation has already been used'; end if;
  update public.role_invitations set revoked_at = now() where id = p_invitation and revoked_at is null;
end;
$$;

-- PM/admin manage the Board: change a title, or remove a member.
-- Admins can remove any staff role.
create or replace function public.set_board_title(p_membership uuid, p_title text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.memberships%rowtype;
begin
  select * into v_m from public.memberships where id = p_membership for update;
  if not found or v_m.role <> 'board_member' then raise exception 'Board membership not found'; end if;
  if not public.is_staff(v_m.subdivision_id) then raise exception 'Not permitted'; end if;
  update public.memberships set board_title = nullif(trim(p_title), '') where id = p_membership;
end;
$$;

create or replace function public.remove_membership(p_membership uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.memberships%rowtype;
begin
  select * into v_m from public.memberships where id = p_membership for update;
  if not found then raise exception 'Membership not found'; end if;
  if v_m.role = 'homeowner' then raise exception 'Homeowner access follows lot ownership and is changed in the directory'; end if;
  if not (public.has_role(v_m.subdivision_id, array['admin']::public.app_role[])
          or (v_m.role = 'board_member' and public.is_staff(v_m.subdivision_id))) then
    raise exception 'Not permitted';
  end if;
  if v_m.user_id = auth.uid() then raise exception 'You cannot remove your own access'; end if;
  delete from public.memberships where id = p_membership;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function permissions (new functions are executable by PUBLIC by default)
-- ---------------------------------------------------------------------------
revoke execute on function
  public.redeem_invite_code(text),
  public.revoke_role_invitation(uuid),
  public.set_board_title(uuid, text),
  public.remove_membership(uuid),
  public.kick_notification_sender(),
  public.claim_notifications(integer),
  public.notify_roles(public.applications, public.app_role[], text, text, text, text),
  public.notify_applicant(public.applications, text, text, text),
  public.applications_after_status_change(),
  public.role_invitations_before_insert()
from public, anon;

grant execute on function
  public.redeem_invite_code(text),
  public.revoke_role_invitation(uuid),
  public.set_board_title(uuid, text),
  public.remove_membership(uuid)
to authenticated;

revoke execute on function
  public.kick_notification_sender(),
  public.claim_notifications(integer),
  public.notify_roles(public.applications, public.app_role[], text, text, text, text),
  public.notify_applicant(public.applications, text, text, text),
  public.applications_after_status_change(),
  public.role_invitations_before_insert()
from authenticated;

grant execute on function public.claim_notifications(integer) to service_role;
