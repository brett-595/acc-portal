-- ACC Portal: core schema
-- Directory (subdivisions, lots, ownerships), users (profiles, memberships),
-- applications and their attachments, comments, votes, status history,
-- governing documents and an append-only audit log.

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.app_role as enum ('homeowner', 'property_manager', 'board_member', 'admin');

create type public.application_status as enum (
  'draft', 'submitted', 'info_requested', 'pm_review', 'with_board',
  'approved', 'approved_with_conditions', 'denied', 'withdrawn', 'completed'
);

create type public.decision_type as enum ('approve', 'approve_with_conditions', 'deny');
create type public.comment_visibility as enum ('internal', 'homeowner');
create type public.comment_kind as enum ('comment', 'question', 'answer');
create type public.document_type as enum ('ccr', 'bylaws', 'design_guidelines', 'colour_palette', 'form', 'other');

-- ---------------------------------------------------------------------------
-- Shared trigger: keep updated_at current
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Subdivisions and lots
-- ---------------------------------------------------------------------------
create table public.subdivisions (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  hoa_name            text,
  management_company  text,
  board_quorum        integer not null default 3 check (board_quorum > 0),
  response_days       integer not null default 45 check (response_days > 0),
  reminder_days       integer not null default 7 check (reminder_days > 0),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
comment on column public.subdivisions.response_days is 'CC&R response window for ACC decisions, in days';

create table public.lots (
  id              uuid primary key default gen_random_uuid(),
  subdivision_id  uuid not null references public.subdivisions(id) on delete restrict,
  lot_number      text not null,
  street_address  text not null,
  city            text,
  state           text,
  postal_code     text,
  parcel_id       text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (subdivision_id, lot_number)
);
create index lots_subdivision_idx on public.lots (subdivision_id);
create index lots_address_idx on public.lots (lower(street_address));

-- ---------------------------------------------------------------------------
-- Users: profile per auth user, role per subdivision
-- ---------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  username    text not null,
  full_name   text,
  email       text,
  phone       text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint username_format check (username ~ '^[A-Za-z0-9_.-]{3,32}$')
);
create unique index profiles_username_key on public.profiles (lower(username));

create table public.memberships (
  id              uuid primary key default gen_random_uuid(),
  subdivision_id  uuid not null references public.subdivisions(id) on delete cascade,
  user_id         uuid not null references public.profiles(id) on delete cascade,
  role            public.app_role not null,
  created_at      timestamptz not null default now(),
  unique (subdivision_id, user_id)
);
create index memberships_user_idx on public.memberships (user_id);

-- Homeowner directory: one row per owner of record per lot, end-dated on sale.
-- user_id is null until the owner registers and claims the lot.
create table public.ownerships (
  id               uuid primary key default gen_random_uuid(),
  lot_id           uuid not null references public.lots(id) on delete restrict,
  user_id          uuid references public.profiles(id) on delete set null,
  owner_name       text not null,
  mailing_address  text,
  email            text,
  phone            text,
  start_date       date not null default current_date,
  end_date         date,
  invite_code      text unique,
  verified_at      timestamptz,
  verified_by      uuid references public.profiles(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (end_date is null or end_date >= start_date)
);
create index ownerships_lot_idx on public.ownerships (lot_id);
create index ownerships_user_idx on public.ownerships (user_id);

-- ---------------------------------------------------------------------------
-- Configurable project types (global when subdivision_id is null)
-- ---------------------------------------------------------------------------
create table public.project_types (
  id              uuid primary key default gen_random_uuid(),
  subdivision_id  uuid references public.subdivisions(id) on delete cascade,
  name            text not null,
  sort_order      integer not null default 100,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now()
);

insert into public.project_types (name, sort_order) values
  ('Exterior paint', 10),
  ('Roof', 20),
  ('Fence', 30),
  ('Shed or outbuilding', 40),
  ('Patio or deck', 50),
  ('Landscaping', 60),
  ('Solar panels', 70),
  ('Windows or doors', 80),
  ('Other', 999);

-- ---------------------------------------------------------------------------
-- Applications
-- ---------------------------------------------------------------------------
create sequence public.application_ref_seq;

create table public.applications (
  id                       uuid primary key default gen_random_uuid(),
  reference_no             text not null unique,
  subdivision_id           uuid not null references public.subdivisions(id) on delete restrict,
  lot_id                   uuid not null references public.lots(id) on delete restrict,
  applicant_id             uuid not null references public.profiles(id) on delete restrict,

  -- Contact details captured at submission (prefilled from profile, editable)
  applicant_name           text not null,
  applicant_email          text,
  applicant_phone          text,

  -- Scope of work
  project_type_id          uuid references public.project_types(id),
  project_type_other       text,
  title                    text not null,
  scope_description        text not null,
  materials                text,
  colours                  text,
  dimensions               text,
  location_on_lot          text,
  contractor_name          text,
  target_start_date        date,
  est_completion_date      date,
  acknowledged_ccrs        boolean not null default false,

  -- Workflow
  status                   public.application_status not null default 'draft',
  pm_recommendation        public.decision_type,
  pm_recommendation_notes  text,
  final_decision           public.decision_type,
  decision_conditions      text,
  decision_reason          text,
  ccr_reference            text,
  decided_by               uuid references public.profiles(id),

  submitted_at             timestamptz,
  forwarded_at             timestamptz,
  decided_at               timestamptz,
  withdrawn_at             timestamptz,
  completed_at             timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),

  check (est_completion_date is null or target_start_date is null or est_completion_date >= target_start_date)
);
create index applications_subdivision_status_idx on public.applications (subdivision_id, status);
create index applications_lot_idx on public.applications (lot_id);
create index applications_applicant_idx on public.applications (applicant_id);
create index applications_submitted_idx on public.applications (submitted_at desc);

create table public.application_attachments (
  id              uuid primary key default gen_random_uuid(),
  application_id  uuid not null references public.applications(id) on delete restrict,
  storage_path    text not null unique,
  file_name       text not null,
  mime_type       text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes      bigint not null check (size_bytes > 0 and size_bytes <= 15728640),
  uploaded_by     uuid not null references public.profiles(id),
  created_at      timestamptz not null default now()
);
create index attachments_application_idx on public.application_attachments (application_id);

create table public.application_comments (
  id              uuid primary key default gen_random_uuid(),
  application_id  uuid not null references public.applications(id) on delete restrict,
  author_id       uuid not null references public.profiles(id),
  visibility      public.comment_visibility not null default 'homeowner',
  kind            public.comment_kind not null default 'comment',
  reply_to_id     uuid references public.application_comments(id),
  body            text not null check (length(trim(body)) > 0),
  created_at      timestamptz not null default now()
);
create index comments_application_idx on public.application_comments (application_id, created_at);

create table public.board_votes (
  id               uuid primary key default gen_random_uuid(),
  application_id   uuid not null references public.applications(id) on delete restrict,
  board_member_id  uuid not null references public.profiles(id),
  vote             public.decision_type not null,
  conditions       text,
  rationale        text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (application_id, board_member_id)
);

create table public.status_events (
  id              bigint generated always as identity primary key,
  application_id  uuid not null references public.applications(id) on delete restrict,
  from_status     public.application_status,
  to_status       public.application_status not null,
  actor_id        uuid references public.profiles(id),
  created_at      timestamptz not null default now()
);
create index status_events_application_idx on public.status_events (application_id, created_at);

-- ---------------------------------------------------------------------------
-- Governing documents (CC&Rs, By-laws, guidelines) with version history
-- ---------------------------------------------------------------------------
create table public.governing_documents (
  id              uuid primary key default gen_random_uuid(),
  subdivision_id  uuid not null references public.subdivisions(id) on delete restrict,
  doc_type        public.document_type not null,
  title           text not null,
  version         text not null,
  effective_date  date not null,
  is_current      boolean not null default true,
  storage_path    text not null unique,
  file_name       text not null,
  uploaded_by     uuid references public.profiles(id),
  retired_at      timestamptz,
  created_at      timestamptz not null default now()
);
-- Only one current version per document title in a subdivision
create unique index governing_documents_one_current
  on public.governing_documents (subdivision_id, doc_type, lower(title))
  where is_current;

-- ---------------------------------------------------------------------------
-- Append-only audit log
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id          bigint generated always as identity primary key,
  table_name  text not null,
  record_id   text,
  action      text not null,
  actor_id    uuid,
  old_data    jsonb,
  new_data    jsonb,
  created_at  timestamptz not null default now()
);
create index audit_log_record_idx on public.audit_log (table_name, record_id);

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
create trigger subdivisions_updated_at before update on public.subdivisions for each row execute function public.set_updated_at();
create trigger lots_updated_at before update on public.lots for each row execute function public.set_updated_at();
create trigger profiles_updated_at before update on public.profiles for each row execute function public.set_updated_at();
create trigger ownerships_updated_at before update on public.ownerships for each row execute function public.set_updated_at();
create trigger applications_updated_at before update on public.applications for each row execute function public.set_updated_at();
create trigger board_votes_updated_at before update on public.board_votes for each row execute function public.set_updated_at();
