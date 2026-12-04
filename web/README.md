# ACC Portal: web app

Static web app for homeowners, property managers and the Board. Homeowners register, link their property, and submit and track Architectural Control Committee applications; the property manager reviews them; the Board decides. It talks directly to Supabase; every permission is enforced by the database (see `../supabase`).

No build step: plain HTML, CSS and JavaScript modules. `supabase-js` loads from esm.sh.

## Screens

| Route | Screen |
| --- | --- |
| `#/login` | Sign in (email + password) |
| `#/register` | Create account: full name, username, email, phone, password |
| `#/forgot`, `#/reset` | Request a reset link, then choose a new password |
| `#/claim` | Enter an invitation code: links a property, or activates PM / Board access |
| `#/` | My applications, with a callout when the PM is waiting on a reply |
| `#/new`, `#/app/<id>/edit` | Application form: property, contact, scope, timing, attachments (PDF/JPG/PNG, max 10 × 15 MB), CC&R acknowledgement; save draft or submit |
| `#/app/<id>` | Status, Board decision, messages with the PM (reply/answer), details, files, progress timeline, withdraw |
| `#/documents` | Current CC&Rs, By-laws and design guidelines |

Property manager (roles `property_manager`, `admin`):

| Route | Screen |
| --- | --- |
| `#/pm` | Review queue: To review, Ready to file, Waiting on homeowner, With the Board, Rejected, All; search and community filter |
| `#/pm/app/<id>` | Review: approve and send to Board (with recommendation), ask for more information, reject with a reason, take back from Board, file with a reference, mark work complete; internal notes; email log |
| `#/records` | Filed applications per community, with the community's records location |
| `#/record/<id>` | Printable decision record (print or save as PDF for the community repository) |
| `#/team` | Board and PM accounts, invitation codes, Board titles (e.g. Chairman), records location |

Board (role `board_member`):

| Route | Screen |
| --- | --- |
| `#/board` | Awaiting decision and Decided lists |
| `#/board/app/<id>` | PM recommendation, details, files, notes; record Approve / Approve with conditions / Deny; send back to PM |

Someone with several roles gets a view switcher in the header. Homeowner drafts are never visible to the PM or Board.

## Run locally

```bash
cd web
python3 -m http.server 8000
# open http://localhost:8000
```

Add `http://localhost:8000` to Supabase → Authentication → URL Configuration → Redirect URLs so email links work locally.

## Deploy (GitHub Pages)

`.github/workflows/deploy-web.yml` publishes `web/` whenever it changes on `main`.

1. In GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. In Supabase: **Authentication → URL Configuration**:
   - Site URL: `https://brett-595.github.io/acc-portal/`
   - Redirect URLs: add `https://brett-595.github.io/acc-portal/**`
3. Push to `main` (or run the workflow by hand from the Actions tab).

## Configuration

`js/config.js` holds the Supabase URL and **publishable** key. The publishable key is designed to be public, because row-level security decides what each signed-in user can see. Never put the `service_role` / secret key in this folder.

## Not yet included

- Profile editing
