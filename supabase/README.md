# ACC Portal — Supabase database

Database for the Architectural Control Committee portal: homeowner directory, ACC applications and their review workflow, governing documents and an audit trail.

## Migrations (apply in order)

| File | What it does |
| --- | --- |
| `20261202000001_core_schema.sql` | Enums, tables, indexes, default project types |
| `20261202000002_workflow_rules.sql` | Role helpers, profile creation on sign-up, `claim_lot` invitation codes, application reference numbers, status-transition rules, status history, comment/vote/attachment rules, audit log triggers |
| `20261202000003_row_level_security.sql` | Row-level security on every table, function permissions |
| `20261202000004_storage.sql` | Private buckets `application-attachments` and `governing-documents` plus their access policies |
| `20261202000005_foreign_key_indexes.sql` | Remaining foreign-key indexes |
| `20261202000006_username_available.sql` | `username_available()` check used by the sign-up form |

`seed.sql` loads demo data (Demo Subdivision, lots 101–105, one test user per role). Development only.

`tests/workflow_and_rls_test.sql` walks one application from draft to Board decision as each role, checks what each role can and can't do, then rolls everything back. Paste it into the SQL editor; the error message it raises is the test report.

## Tables

| Table | Purpose |
| --- | --- |
| `subdivisions` | HOA/subdivision settings: Board quorum, CC&R response window |
| `lots` | Every lot and street address |
| `ownerships` | Homeowner directory: owner of record per lot, end-dated on sale, with invitation code |
| `profiles` | One per signed-up user (created automatically from `auth.users`) |
| `memberships` | User's role in a subdivision: `homeowner`, `property_manager`, `board_member`, `admin` |
| `project_types` | Configurable list (paint, roof, fence, shed, patio, …) |
| `applications` | ACC requests: scope, dates, status, PM recommendation, Board decision |
| `application_attachments` | Metadata for uploaded PDFs/photos (files live in Storage) |
| `application_comments` | PM questions, homeowner answers, internal notes |
| `board_votes` | One vote per Board member per application |
| `status_events` | Every status change with who and when |
| `governing_documents` | CC&Rs, By-laws, guidelines with versions and effective dates |
| `audit_log` | Append-only log of every insert/update/delete on key tables |

## Application statuses

```
draft -> submitted -> pm_review <-> info_requested
                          |
                          v
                      with_board -> approved | approved_with_conditions | denied
approved / approved_with_conditions -> completed
draft / submitted / pm_review / info_requested / with_board -> withdrawn
```

The database enforces who can make each move (see `applications_before_update`). Examples: only the applicant submits; only PM/admin forwards to the Board and must add a recommendation first; only a Board member records the decision; denials need a reason; approvals with conditions need the conditions. A homeowner's `answer` comment moves an application from `info_requested` back to `pm_review` automatically.

## Homeowner sign-up flow

1. Homeowner signs up with Supabase Auth, passing `username`, `full_name` and optionally `phone` in user metadata. A `profiles` row is created automatically.
2. They enter the invitation code from their mailing; the app calls `rpc('claim_lot', { p_invite_code })`. This links them to the lot and gives them the homeowner role.
3. Until a lot is claimed (or the PM links it), they can't create applications.

## Storage paths

- `application-attachments/<application_id>/<file>`: PDF, JPG, PNG; 15 MB max
- `governing-documents/<subdivision_id>/<file>`: PDF; 50 MB max

Both buckets are private. Serve files with `createSignedUrl`.

## Not yet built (by design)

- Email notifications: to be handled by an Edge Function or database webhook once the email provider is chosen.
- Automatic decision when the Board quorum is reached: currently a Board member records the decision. This waits on the brief's open question about how the Board decides.
- Reports and reminders: phase 2.
