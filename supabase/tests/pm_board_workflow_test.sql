-- ACC Portal: property manager and Board workflow test.
-- Walks applications through reject -> resubmit -> approve -> Board decision ->
-- filing as each demo user (via JWT claims), checks privacy, emails and
-- invitations, then raises an exception so EVERYTHING is rolled back. The
-- exception message is the test report. Requires seed.sql.
do $$
declare
  ho1   constant text := 'aaaaaaaa-0000-0000-0000-000000000001';
  ho2   constant text := 'aaaaaaaa-0000-0000-0000-000000000002';
  pm    constant text := 'aaaaaaaa-0000-0000-0000-000000000003';
  board constant text := 'aaaaaaaa-0000-0000-0000-000000000004';
  admin constant text := 'aaaaaaaa-0000-0000-0000-000000000005';
  sub   constant uuid := '11111111-1111-1111-1111-111111111111';
  lot101 constant uuid := '22222222-0000-0000-0000-000000000101';
  lot102 constant uuid := '22222222-0000-0000-0000-000000000102';
  app uuid; app2 uuid; n int; s text; code text; r jsonb; fails int := 0;
  log text := E'\n';

begin
  perform set_config('role', 'authenticated', true);

  -- ---- Homeowner drafts are private ----------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', ho1, 'role', 'authenticated')::text, true);
  insert into public.applications (subdivision_id, lot_id, applicant_id, applicant_name, applicant_email, title, scope_description, target_start_date, acknowledged_ccrs)
  values (sub, lot101, ho1::uuid, 'Hannah Homeowner', 'homeowner1@example.test', 'Backyard pergola', 'Cedar pergola 12x14', current_date + 30, true)
  returning id into app;

  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  select count(*) into n from public.applications where id = app;
  if n = 0 then log := log || E'PASS  PM cannot see a homeowner draft\n';
  else log := log || E'FAIL  PM can see a homeowner draft\n'; fails := fails + 1; end if;

  -- ---- Submit: PM is emailed ------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', ho1, 'role', 'authenticated')::text, true);
  update public.applications set status = 'submitted' where id = app;
  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  select count(*) into n from public.applications where id = app;
  if n = 1 then log := log || E'PASS  PM sees it once submitted\n';
  else log := log || E'FAIL  PM cannot see submitted application\n'; fails := fails + 1; end if;
  select count(*) into n from public.notifications where application_id = app and event = 'submitted' and recipient_email = 'pm@example.test';
  if n = 1 then log := log || E'PASS  PM emailed on submission\n';
  else log := log || 'FAIL  PM submission emails: ' || n || E'\n'; fails := fails + 1; end if;

  -- Board cannot see it yet
  perform set_config('request.jwt.claims', json_build_object('sub', board, 'role', 'authenticated')::text, true);
  select count(*) into n from public.applications where id = app;
  if n = 0 then log := log || E'PASS  Board cannot see it before the PM approves\n';
  else log := log || E'FAIL  Board sees it before PM approval\n'; fails := fails + 1; end if;

  -- ---- PM rejects: reason required, homeowner emailed, message in thread ------
  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  update public.applications set status = 'pm_review' where id = app;
  begin
    update public.applications set status = 'rejected' where id = app;
    log := log || E'FAIL  rejected without a reason\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  rejection needs a reason\n'; end;
  update public.applications set status = 'rejected', rejection_reason = 'Pergola exceeds the 10 ft height limit (Design Guidelines 4.2).' where id = app;
  select count(*) into n from public.notifications where application_id = app and event = 'rejected' and recipient_email = 'homeowner1@example.test';
  if n = 1 then log := log || E'PASS  homeowner emailed the rejection\n';
  else log := log || E'FAIL  no rejection email\n'; fails := fails + 1; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ho1, 'role', 'authenticated')::text, true);
  select count(*) into n from public.application_comments where application_id = app and body like 'Application rejected:%';
  if n = 1 then log := log || E'PASS  homeowner sees the rejection message\n';
  else log := log || E'FAIL  rejection message missing for homeowner\n'; fails := fails + 1; end if;

  -- ---- Homeowner revises and resubmits -----------------------------------------
  update public.applications set scope_description = 'Cedar pergola 12x14, 9 ft tall' where id = app;
  update public.applications set status = 'submitted' where id = app;
  select status::text into s from public.applications where id = app;
  if s = 'submitted' then log := log || E'PASS  homeowner revised and resubmitted\n';
  else log := log || 'FAIL  resubmit left status ' || s || E'\n'; fails := fails + 1; end if;

  -- ---- PM approves straight from the queue: Board emailed ------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  begin
    update public.applications set status = 'with_board' where id = app;
    log := log || E'FAIL  forwarded without a recommendation\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  forwarding needs a recommendation\n'; end;
  update public.applications set pm_recommendation = 'approve', pm_recommendation_notes = 'Now within height limit.', status = 'with_board' where id = app;
  select count(*) into n from public.notifications where application_id = app and event = 'with_board' and recipient_email = 'board@example.test';
  if n = 1 then log := log || E'PASS  Board emailed when PM approves\n';
  else log := log || E'FAIL  Board not emailed\n'; fails := fails + 1; end if;

  -- Homeowner cannot record a Board decision
  perform set_config('request.jwt.claims', json_build_object('sub', ho1, 'role', 'authenticated')::text, true);
  begin
    update public.applications set status = 'approved' where id = app;
    log := log || E'FAIL  homeowner approved their own application\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  homeowner cannot decide\n'; end;

  -- PM cannot record a Board decision
  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  begin
    update public.applications set status = 'approved' where id = app;
    log := log || E'FAIL  PM recorded a Board decision\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  PM cannot record the Board decision\n'; end;

  -- ---- Board approves with conditions: homeowner and PM emailed -------------------
  perform set_config('request.jwt.claims', json_build_object('sub', board, 'role', 'authenticated')::text, true);
  select count(*) into n from public.applications where id = app;
  if n = 1 then log := log || E'PASS  Board sees the approved application\n';
  else log := log || E'FAIL  Board cannot see forwarded application\n'; fails := fails + 1; end if;
  update public.applications set status = 'approved_with_conditions', decision_conditions = 'Stain to match house trim.' where id = app;
  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  select count(*) into n from public.notifications where application_id = app and event = 'decision';
  if n = 2 then log := log || E'PASS  decision emailed to homeowner and PM\n';
  else log := log || 'FAIL  decision emails: ' || n || E'\n'; fails := fails + 1; end if;

  -- ---- PM files it ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', ho1, 'role', 'authenticated')::text, true);
  begin
    update public.applications set filed_at = now(), filing_reference = 'x' where id = app;
    log := log || E'FAIL  homeowner filed\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  only the PM can file\n'; end;
  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  update public.applications set filed_at = now(), filing_reference = 'Demo/ACC/2026/pergola-101.pdf' where id = app;
  select count(*) into n from public.applications where id = app and filed_at is not null and filed_by = pm::uuid;
  if n = 1 then log := log || E'PASS  PM filed with reference\n';
  else log := log || E'FAIL  filing not recorded\n'; fails := fails + 1; end if;

  -- ---- Invitations: PM invites a Chairman; a homeowner redeems it ------------------
  insert into public.role_invitations (subdivision_id, role, board_title) values (sub, 'board_member', 'Chairman')
  returning role_invitations.code into code;
  begin
    insert into public.role_invitations (subdivision_id, role) values (sub, 'admin');
    log := log || E'FAIL  PM created an admin invitation\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  PM can only invite Board members\n'; end;

  perform set_config('request.jwt.claims', json_build_object('sub', ho2, 'role', 'authenticated')::text, true);
  r := public.redeem_invite_code(lower(code));
  select count(*) into n from public.memberships where user_id = ho2::uuid and subdivision_id = sub;
  if r ->> 'kind' = 'role' and n = 2 then log := log || E'PASS  homeowner became Chairman and kept homeowner access\n';
  else log := log || 'FAIL  redeem: ' || coalesce(r::text, 'null') || ' memberships ' || n || E'\n'; fails := fails + 1; end if;
  begin
    perform public.redeem_invite_code(code);
    log := log || E'FAIL  code reused\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  invitation codes work once\n'; end;

  -- ---- A Board member cannot decide their own application ---------------------------
  insert into public.applications (subdivision_id, lot_id, applicant_id, applicant_name, title, scope_description, target_start_date, acknowledged_ccrs)
  values (sub, lot102, ho2::uuid, 'Omar Owner', 'New fence', 'Cedar fence', current_date + 20, true)
  returning id into app2;
  update public.applications set status = 'submitted' where id = app2;
  perform set_config('request.jwt.claims', json_build_object('sub', pm, 'role', 'authenticated')::text, true);
  update public.applications set pm_recommendation = 'approve', status = 'with_board' where id = app2;
  perform set_config('request.jwt.claims', json_build_object('sub', ho2, 'role', 'authenticated')::text, true);
  begin
    update public.applications set status = 'approved' where id = app2;
    log := log || E'FAIL  Board member approved their own application\n'; fails := fails + 1;
  exception when others then log := log || E'PASS  Board member cannot decide their own application\n'; end;

  -- As the new Chairman they now see applications that reached the Board
  select count(*) into n from public.applications where id = app;
  if n = 1 then log := log || E'PASS  new Chairman sees applications sent to the Board\n';
  else log := log || E'FAIL  new Chairman cannot see Board applications\n'; fails := fails + 1; end if;

  -- Homeowners never read the email log
  perform set_config('request.jwt.claims', json_build_object('sub', ho1, 'role', 'authenticated')::text, true);
  select count(*) into n from public.notifications;
  if n = 0 then log := log || E'PASS  homeowner cannot read the email log\n';
  else log := log || E'FAIL  homeowner reads email log\n'; fails := fails + 1; end if;

  raise exception '%', log || E'\n' || case when fails = 0 then 'ALL PASSED' else fails || ' FAILED' end
                        || E'\n(everything above was rolled back)';
end $$;
