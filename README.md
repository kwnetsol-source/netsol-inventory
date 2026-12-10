# NETSOL Inventory Management System

A static HTML/CSS/Vanilla JavaScript frontend using Supabase Auth, PostgreSQL, RLS, RPC functions and private Storage. Deployable on GitHub Pages.

## Included
- `index.html` – application interface and dialogs
- `styles.css` – responsive Midnight Navy / Royal Gold design
- `app.js` – Supabase integration and application logic
- `supabase.sql` – database schema, RLS, stock RPCs, profile trigger and image bucket

## 1. Create Supabase project
1. Open https://supabase.com and create a project.
2. Wait for database provisioning.
3. Open **SQL Editor → New query**.
4. Copy all contents of `supabase.sql`, paste and Run.
5. Open **Project Settings → API** (or API Keys). Copy the Project URL and the publishable/anon key. Never copy the `service_role` or secret key into the browser.

## 2. Create the first administrator
1. Open **Authentication → Users → Add user**.
2. Create the NETSOL administrator with email and password. Confirm the user if the dashboard offers that option.
3. Copy the user's UUID.
4. Open SQL Editor and run (replace the UUID):
   ```sql
   update public.profiles
   set role='admin', full_name='NETSOL Administrator', is_active=true
   where id='PASTE-AUTH-USER-UUID-HERE';
   ```
5. Sign in to the app using that email/password.

The SQL trigger creates a `staff` profile for each new Auth user. For a simple controlled rollout, create staff users in Supabase Authentication, then they can sign in. The Admin page can promote/demote and disable/enable users.

## 3. Configure and test locally
1. Keep `index.html`, `styles.css` and `app.js` in the same folder.
2. Open `index.html` in a modern browser. If your browser blocks local scripts, use VS Code Live Server or another static local web server.
3. Enter the Supabase Project URL and publishable/anon key in the setup screen.
4. Sign in as administrator.
5. Add a test product with opening quantity. Check that an `OPENING` stock transaction appears.
6. Record Stock In and Stock Out. Verify quantity changes and that a Stock Out greater than available stock is rejected.
7. Create a second Auth user to test Staff access.

## 4. Deploy to GitHub Pages
1. Create a GitHub repository, e.g. `netsol-inventory`.
2. Upload `index.html`, `styles.css`, `app.js` and optionally this README.
3. In repository **Settings → Pages**, choose **Deploy from a branch**.
4. Select branch `main`, folder `/ (root)`, then Save.
5. Wait for GitHub Pages to publish. Open the Pages URL and enter the Supabase project URL/key.
6. In Supabase **Authentication → URL Configuration**, set the Site URL to your GitHub Pages URL, e.g. `https://YOUR-ORG.github.io/netsol-inventory/`. Add that exact URL under Redirect URLs if you later add password recovery or OAuth.

## 5. Security notes
- The browser must contain only the Supabase publishable/anon key. RLS is the security boundary.
- Do not disable RLS. Do not expose a service-role/secret key.
- Admin-only product create/update/delete and stock adjustments are enforced in the database, not just hidden in the UI.
- Staff can read inventory and record Stock In / Stock Out via the RPC. They cannot directly edit product quantities.
- Product records with transaction history cannot be deleted; history is retained.
- Disable public sign-up if your company does not want open registration. Create users in Supabase Auth dashboard; the trigger creates their staff profile.
- Keep database backups enabled and periodically export critical records.

## Current scope and deliberate limitations
- Currency display is KWD.
- CSV import/export is included. Excel `.xlsx` and PDF generation are not included in this starter; CSV opens in Excel. Add a trusted client-side library or server-side reporting function for formatted XLSX/PDF.
- Image upload is supported for existing products by an administrator. The bucket is private; this starter stores the path but does not yet render signed image previews.
- The current stock model maintains one quantity per product and a current location. `TRANSFER` logs a location change but does not maintain separate per-location balances. For true multi-warehouse stock, introduce a `product_stock_by_location` table and location-aware transaction RPC before using transfers operationally.
- The starter includes product, stock transaction, profile and activity log tables. Dedicated normalized `locations`, `manufacturers` and `systems` tables can be added if you need controlled master data rather than values entered on products.
- The app loads up to 500 most recent stock movements. For large deployments, add pagination and server-side report queries.
- Test all workflows with non-production sample data before go-live.

## Troubleshooting
- **Profile not found:** SQL trigger may not have run for an existing user. Insert the matching profile manually in SQL Editor, or create the user after running the SQL.
- **Permission denied / RLS:** Confirm SQL script ran fully and the user has an active profile. Do not solve this by turning RLS off.
- **Admin buttons missing:** Promote the correct Auth user's UUID to `admin`, then sign out and sign in again.
- **Login redirect:** Set Supabase Site URL to the exact GitHub Pages URL.
- **Image upload denied:** Only admin profiles can upload; ensure `product-images` bucket and Storage policies exist.
