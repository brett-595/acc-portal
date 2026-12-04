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
| `20261203000001_rejected_status.sql` | Adds the `rejected` status |
| `20261203000002_pm_board_workflow.sql` | PM reject / approve, filing, private drafts, several roles per person, Board titles, staff invitation codes, email outbox and its triggers |
| `20261203000003_notification_delivery.sql` | pg_net + pg_cron wiring that calls the `send-notifications` Edge Function (project-specific URL) |

`seed.sql` loads demo data (Demo Subdivision, lots 101–105, one test user per role). Development only.

`tests/pm_board_workflow_test.sql` checks the property manager and Board workflow (22 checks: private drafts, reject and resubmit, approve to Board, Board decision, emails, filing, invitations, no self-review) and rolls everything back.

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
| `notifications` | Email outbox: one row per email, with delivery status. Staff can read their community's log |
| `role_invitations` | One-time codes that give someone property manager, admin or Board access |
| `app_settings` | Internal settings read only by database functions (the Edge Function URL) |

## Application statuses

```
draft / rejected -> submitted -> pm_review <-> info_requested
                                    |
                     rejected <-----+-----> with_board -> approved | approved_with_conditions | denied
                  (back to homeowner)                          |
                                                    PM files it (filed_at); approved work -> completed
any open status -> withdrawn (homeowner)
```

The database enforces who can make each move (see `applications_before_update`):

- Drafts are private. The PM sees an application once it is submitted; the Board once the PM sends it to them.
- Only the PM/admin rejects (reason required) or sends to the Board (recommendation required). A rejected application goes back to the homeowner, who can edit and resubmit it, or withdraw it.
- Only a Board member records the decision; denials need a reason and conditional approvals need conditions.
- Only the PM files a decided application (`filed_at`, `filed_by`, `filing_reference`). Each community can store its `records_location`.
- Nobody reviews or decides their own application (a Board member is often also a homeowner).
- A homeowner's `answer` comment moves an application from `info_requested` back to `pm_review` automatically.

## Emails

Every workflow step queues emails in `notifications` (trigger `applications_after_status_change`):

| Step | Who is emailed |
| --- | --- |
| Submitted or resubmitted | Property managers |
| More information requested | Homeowner |
| Rejected by PM | Homeowner (with the reason) |
| Approved by PM, sent to Board | Board members |
| Board decision | Homeowner and property managers |
| Board sends it back | Property managers |

The `send-notifications` Edge Function (`functions/send-notifications`) delivers them through [Resend](https://resend.com). It runs straight after each step (pg_net) and every 5 minutes as a retry (pg_cron). Until its secrets are set, emails stay queued and the PM's application page shows them as "queued".

To turn email on, in Supabase: **Edge Functions → Secrets**, add `RESEND_API_KEY` and `EMAIL_FROM` (for example `ACC Portal <acc@yourdomain.com>`, on a domain verified in Resend). Optional: `PORTAL_URL`.

## Staff and Board accounts

1. A property manager or admin opens **Team** in the portal and creates an invitation code (PMs can invite Board members, with a title such as Chairman; admins can also invite PMs and admins).
2. The person creates an account in the portal and enters the code. `redeem_invite_code` gives them the role. Codes work once and expire after 14 days.
3. A person can hold several roles in a community, e.g. homeowner and Chairman, and switches between views in the header.

## Homeowner sign-up flow

1. Homeowner signs up with Supabase Auth, passing `username`, `full_name` and optionally `phone` in user metadata. A `profiles` row is created automatically.
2. They enter the invitation code from their mailing; the app calls `rpc('claim_lot', { p_invite_code })`. This links them to the lot and gives them the homeowner role.
3. Until a lot is claimed (or the PM links it), they can't create applications.

## Storage paths

- `application-attachments/<application_id>/<file>`: PDF, JPG, PNG; 15 MB max
- `governing-documents/<subdivision_id>/<file>`: PDF; 50 MB max

Both buckets are private. Serve files with `createSignedUrl`.

## Not yet built (by design)

- Automatic decision when the Board quorum is reached: currently a Board member records the decision. This waits on the brief's open question about how the Board decides.
- Reports and reminders: phase 2.
