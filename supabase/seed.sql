-- ACC Portal: demo data for development and UAT only. Do not run in production.
-- Creates one subdivision, five lots, and five test users (one per role, plus a
-- second homeowner). Test users have NO password: set one from the Supabase
-- dashboard (Authentication > Users > Send password recovery) if you want to sign in as them.

insert into public.subdivisions (id, name, hoa_name, management_company, board_quorum, response_days)
values ('11111111-1111-1111-1111-111111111111', 'Demo Subdivision (test data)', 'Demo HOA', 'Demo Property Management', 2, 45)
on conflict (id) do nothing;

insert into public.lots (id, subdivision_id, lot_number, street_address, city, state, postal_code) values
  ('22222222-0000-0000-0000-000000000101', '11111111-1111-1111-1111-111111111111', '101', '101 Demo Lane', 'Boise', 'ID', '83702'),
  ('22222222-0000-0000-0000-000000000102', '11111111-1111-1111-1111-111111111111', '102', '102 Demo Lane', 'Boise', 'ID', '83702'),
  ('22222222-0000-0000-0000-000000000103', '11111111-1111-1111-1111-111111111111', '103', '103 Demo Lane', 'Boise', 'ID', '83702'),
  ('22222222-0000-0000-0000-000000000104', '11111111-1111-1111-1111-111111111111', '104', '104 Demo Lane', 'Boise', 'ID', '83702'),
  ('22222222-0000-0000-0000-000000000105', '11111111-1111-1111-1111-111111111111', '105', '105 Demo Lane', 'Boise', 'ID', '83702')
on conflict (id) do nothing;

-- Test users (profiles are created by the on_auth_user_created trigger)
insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('00000000-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'homeowner1@example.test', now(), '{"username":"demo_homeowner1","full_name":"Hannah Homeowner"}', '{"provider":"email","providers":["email"]}', now(), now()),
  ('00000000-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'homeowner2@example.test', now(), '{"username":"demo_homeowner2","full_name":"Omar Owner"}', '{"provider":"email","providers":["email"]}', now(), now()),
  ('00000000-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'pm@example.test', now(), '{"username":"demo_pm","full_name":"Paula Manager"}', '{"provider":"email","providers":["email"]}', now(), now()),
  ('00000000-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000004', 'authenticated', 'authenticated', 'board@example.test', now(), '{"username":"demo_board","full_name":"Bob Board"}', '{"provider":"email","providers":["email"]}', now(), now()),
  ('00000000-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000005', 'authenticated', 'authenticated', 'admin@example.test', now(), '{"username":"demo_admin","full_name":"Ada Admin"}', '{"provider":"email","providers":["email"]}', now(), now())
on conflict (id) do nothing;

insert into public.memberships (subdivision_id, user_id, role) values
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000001', 'homeowner'),
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000002', 'homeowner'),
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000003', 'property_manager'),
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000004', 'board_member'),
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000005', 'admin')
on conflict (subdivision_id, user_id) do nothing;

-- Directory: lots 101-102 claimed and verified; 103-105 waiting with invitation codes
insert into public.ownerships (lot_id, user_id, owner_name, email, verified_at, invite_code) values
  ('22222222-0000-0000-0000-000000000101', 'aaaaaaaa-0000-0000-0000-000000000001', 'Hannah Homeowner', 'homeowner1@example.test', now(), null),
  ('22222222-0000-0000-0000-000000000102', 'aaaaaaaa-0000-0000-0000-000000000002', 'Omar Owner', 'homeowner2@example.test', now(), null),
  ('22222222-0000-0000-0000-000000000103', null, 'Lot 103 Owner', null, null, 'DEMO-103'),
  ('22222222-0000-0000-0000-000000000104', null, 'Lot 104 Owner', null, null, 'DEMO-104'),
  ('22222222-0000-0000-0000-000000000105', null, 'Lot 105 Owner', null, null, 'DEMO-105');
