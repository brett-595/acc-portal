# ACC Portal: homeowner web app

Static web app for homeowners to register, link their property, and submit and track Architectural Control Committee applications. It talks directly to Supabase; every permission is enforced by the database (see `../supabase`).

No build step: plain HTML, CSS and JavaScript modules. `supabase-js` loads from esm.sh.

## Screens

| Route | Screen |
| --- | --- |
| `#/login` | Sign in (email + password) |
| `#/register` | Create account: full name, username, email, phone, password |
| `#/forgot`, `#/reset` | Request a reset link, then choose a new password |
| `#/claim` | Link a property with the invitation code from the HOA mailing |
| `#/` | My applications, with a callout when the PM is waiting on a reply |
| `#/new`, `#/app/<id>/edit` | Application form: property, contact, scope, timing, attachments (PDF/JPG/PNG, max 10 × 15 MB), CC&R acknowledgement; save draft or submit |
| `#/app/<id>` | Status, Board decision, messages with the PM (reply/answer), details, files, progress timeline, withdraw |
| `#/documents` | Current CC&Rs, By-laws and design guidelines |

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

- Email notifications (submission receipt, PM questions, decision)
- Property manager and Board screens
- Profile editing
