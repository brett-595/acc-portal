-- ACC Portal: permission and workflow smoke test.
-- Runs as each demo user (via JWT claims), then raises an exception at the end
-- so EVERYTHING is rolled back. The exception message is the test report.
-- Requires seed.sql. Run in the Supabase SQL editor or via execute_sql.
do $$
declare
  ho1   constant text := 'aaaaaaaa-0000-0000-0000-000000000001';
  ho2   constant text := 'aaaaaaaa-0000-0000-0000-000000000002';
  pm    constant text := 'aaaaaaaa-0000-0000-0000-000000000003';
  board constant text := 'aaaaaaaa-0000-0000-0000-000000000004';
  sub   constant uuid := '11111111-1111-1111-1111-111111111111';
  lot101 constant uuid := '22222222-0000-0000-0000-000000000101';
  lot102 constant uuid := '22222222-0000-0000-0000-000000000102';
  app uuid; ref text; n int; s text; fails int := 0;
  log text := E'\n';
begin
  -- ---- helper pattern: become a user -------------------------------------
  -- perform set_config('role','authenticated',true);
  -- perform set_config('request.jwt.claims', json_build_object('sub',<id>,'role','authenticated')::text, true);

  -- 1. Homeowner creates a draft for their own lot
  perform set_config('request.jwt.claims', json_build_object('sub',ho1,'role','authenticated')::text, true);
  perform set_config('role','authenticated',true);
  insert into public.applications (subdivision_id, lot_id, applicant_id, applicant_name, title, scope_description, target_start_date)
  values (sub, lot101, ho1::uuid, 'Hannah Homeowner', 'New garden shed', '8x10 cedar shed in back yard', current_date + 30)
  returning id, reference_no into app, ref;
  log := log || 'PASS 1  homeowner created draft ' || ref || E'\n';

  -- 2. ...but not for someone else's lot
  begin
    insert into public.applications (subdivision_id, lot_id, applicant_id, applicant_name, title, scope_description)
    values (sub, lot102, ho1::uuid, 'Hannah', 'Fence', 'x');
    log := log || 'FAIL 2  homeowner created application on another lot' || E'\n'; fails := fails + 1;
  exception when others then log := log || 'PASS 2  blocked application on a lot they do not own' || E'\n'; end;

  -- 3. Cannot jump straight to the Board
  begin
    update public.applications set status = 'with_board' where id = app;
    log := log || 'FAIL 3  homeowner moved to with_board' || E'\n'; fails := fails + 1;
  exception when others then log := log || 'PASS 3  homeowner cannot skip PM review' || E'\n'; end;

  -- 4. Submit requires CC&R acknowledgement
  begin
    update public.applications set status = 'submitted' where id = app;
    log := log || 'FAIL 4  submitted without acknowledgement' || E'\n'; fails := fails + 1;
  exception when others then log := log || 'PASS 4  submit blocked until CC&Rs acknowledged' || E'\n'; end;

  update public.applications set acknowledged_ccrs = true, status = 'submitted' where id = app;
  log := log || 'PASS 5  homeowner submitted' || E'\n';

  -- 6. Locked after submission
  begin
    update public.applications set title = 'Bigger shed' where id = app;
    log := log || 'FAIL 6  edited after submit' || E'\n'; fails := fails + 1;
  exception when others then log := log || 'PASS 6  details locked after submission' || E'\n'; end;

  -- 7. Other homeowner and Board cannot see it yet
  perform set_config('request.jwt.claims', json_build_object('sub',ho2,'role','authenticated')::text, true);
  select count(*) into n from public.applications;
  log := log || case when n = 0 then 'PASS' else 'FAIL' end || ' 7  other homeowner sees ' || n || ' applications' || E'\n';
  if n <> 0 then fails := fails + 1; end if;

  perform set_config('request.jwt.claims', json_build_object('sub',board,'role','authenticated')::text, true);
  select count(*) into n from public.applications;
  log := log || case when n = 0 then 'PASS' else 'FAIL' end || ' 8  Board sees ' || n || ' applications before forwarding' || E'\n';
  if n <> 0 then fails := fails + 1; end if;

  -- 9. PM requests information; posts a question and an internal note
  perform set_config('request.jwt.claims', json_build_object('sub',pm,'role','authenticated')::text, true);
  update public.applications set status = 'info_requested' where id = app;
  insert into public.application_comments (application_id, author_id, kind, visibility, body)
  values (app, pm::uuid, 'question', 'homeowner', 'What colour will the shed be painted?');
  insert into public.application_comments (application_id, author_id, kind, visibility, body)
  values (app, pm::uuid, 'comment', 'internal', 'Shed is within setback per site plan.');
  log := log || 'PASS 9  PM requested info and added comments' || E'\n';

  -- 10. Homeowner sees only the homeowner-visible comment, answers, status returns to PM
  perform set_config('request.jwt.claims', json_build_object('sub',ho1,'role','authenticated')::text, true);
  select count(*) into n from public.application_comments where application_id = app;
  log := log || case when n = 1 then 'PASS' else 'FAIL' end || ' 10 homeowner sees ' || n || ' of 2 comments (internal hidden)' || E'\n';
  if n <> 1 then fails := fails + 1; end if;
  insert into public.application_comments (application_id, author_id, kind, body)
  values (app, ho1::uuid, 'answer', 'Sage green, matching the house trim.');
  select status into s from public.applications where id = app;
  log := log || case when s = 'pm_review' then 'PASS' else 'FAIL' end || ' 11 homeowner answer moved status to ' || s || E'\n';
  if s <> 'pm_review' then fails := fails + 1; end if;

  -- 12. PM must add a recommendation before forwarding, and cannot decide
  perform set_config('request.jwt.claims', json_build_object('sub',pm,'role','authenticated')::text, true);
  begin
    update public.applications set status = 'with_board' where id = app;
    log := log || 'FAIL 12 forwarded without recommendation' || E'\n'; fails := fails + 1;
  exception when others then log := log || 'PASS 12 forwarding requires a PM recommendation' || E'\n'; end;
  update public.applications
     set pm_recommendation = 'approve', pm_recommendation_notes = 'Meets design guidelines section 4.2.', status = 'with_board'
   where id = app;
  log := log || 'PASS 13 PM forwarded to Board with recommendation' || E'\n';
  begin
    update public.applications set status = 'approved' where id = app;
    log := log || 'FAIL 14 PM recorded final decision' || E'\n'; fails := fails + 1;
  exception when others then log := log || 'PASS 14 PM cannot record the final decision' || E'\n'; end;

  -- 15. Board sees it now, votes, and decides
  perform set_config('request.jwt.claims', json_build_object('sub',board,'role','authenticated')::text, true);
  select count(*) into n from public.applications;
  log := log || case when n = 1 then 'PASS' else 'FAIL' end || ' 15 Board sees ' || n || ' forwarded application' || E'\n';
  if n <> 1 then fails := fails + 1; end if;
  insert into public.board_votes (application_id, board_member_id, vote, rationale)
  values (app, board::uuid, 'approve_with_conditions', 'Fine if colour matches trim');
  begin
    update public.applications set status = 'denied' where id = app;
    log := log || 'FAIL 16 denied without reason' || E'\n'; fails := fails + 1;
  exception when others then log := log || 'PASS 16 denial requires a reason' || E'\n'; end;
  update public.applications
     set status = 'approved_with_conditions', decision_conditions = 'Paint to match existing trim colour.'
   where id = app;
  select final_decision::text into s from public.applications where id = app;
  log := log || case when s = 'approve_with_conditions' then 'PASS' else 'FAIL' end || ' 17 Board decision recorded: ' || s || E'\n';

  -- 18. Homeowner cannot delete records or read the audit log
  perform set_config('request.jwt.claims', json_build_object('sub',ho1,'role','authenticated')::text, true);
  delete from public.applications where id = app;
  get diagnostics n = row_count;
  log := log || case when n = 0 then 'PASS' else 'FAIL' end || ' 18 homeowner deleted ' || n || ' applications' || E'\n';
  if n <> 0 then fails := fails + 1; end if;
  select count(*) into n from public.audit_log;
  log := log || case when n = 0 then 'PASS' else 'FAIL' end || ' 19 homeowner reads ' || n || ' audit rows' || E'\n';
  if n <> 0 then fails := fails + 1; end if;
  select count(*) into n from public.status_events where application_id = app;
  log := log || 'INFO 20 status history entries visible to homeowner: ' || n || E'\n';

  -- 21. Invitation code claims a lot
  perform set_config('request.jwt.claims', json_build_object('sub',ho2,'role','authenticated')::text, true);
  perform public.claim_lot('demo-103');
  log := log || case when public.owns_lot('22222222-0000-0000-0000-000000000103') then 'PASS' else 'FAIL' end
             || ' 21 invitation code linked lot 103 to homeowner 2' || E'\n';

  perform set_config('role','postgres',true);
  raise exception 'TEST REPORT (rolled back) - % failure(s)%', fails, log;
end;
$$;
