# BioSenses Portal

One website, one login and one Firebase project (`biosensesportal`) for:

| App | What it does |
|---|---|
| **Referral Manager** | Referral Out / Referral In price lists per lab (JOD), categories, price calculator with a lab-by-lab comparison, Excel / Word / PDF exports |
| **Loyalty (Athar)** | B2C and B2B profiles, points earned and redeemed (balance checks), automatic expiry (12 months, 18 for B2C Premium), birthdays and anniversaries, expiring points, "needs review" list |
| **Lab Inventory** | One supplier list, disposables price comparison, kits stock with low-stock alerts, orders with automatic numbers (ORD-YYYY-0001), several invoices per order, several payments per invoice (incl. CliQ), invoice and receipt files |
| **Communication** | WhatsApp templates (EN/AR), audiences from Loyalty / Excel / typed numbers, personal fields like `{name}` and `{balance}`, a saved send queue, and a full message log |
| **Administration** | User accounts, roles and permissions, audit trail, data migration from the old apps |

Every list has search, filters, sorting, paging, Excel/CSV export, and (where it makes sense) bulk import from Excel with a preview.

---

## 1. Firebase setup (once)

In the [Firebase console](https://console.firebase.google.com/) → project **biosensesportal**:

1. **Authentication → Get started → Sign-in method → Email/Password → Enable.**
2. **Realtime Database → Create database** (if not created yet) → **Rules** tab → replace everything with the contents of [`database.rules.json`](database.rules.json) → **Publish**.
   These rules only let signed-in, active portal users in, and each app's data can only be read by roles that have access to that app.
3. *(Optional but recommended)* **Storage → Get started** → **Rules** tab → paste [`storage.rules`](storage.rules) → **Publish**.
   Storage needs the Blaze (pay-as-you-go) plan; its free allowance easily covers invoice PDFs. Without Storage, uploaded files of up to 3 MB are kept in the database instead.
4. **Authentication → Settings → Authorized domains → Add domain**: the address where the portal is hosted (for example `biosenseslabs.github.io`).

## 2. Put it online (GitHub Pages)

1. Create a new repository (e.g. `BioSensesPortal`) and upload **all files and folders of this package** to it, keeping the structure.
2. Repository **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save**.
3. After a minute the portal is at `https://<your-account>.github.io/BioSensesPortal/`.

No build step is needed; it is plain HTML/JavaScript.

> To try it on your own computer instead, run `python -m http.server` in this folder and open http://localhost:8000. Opening `index.html` directly as a file does not work, because browsers block JavaScript modules loaded from files.

## 3. First sign-in: create the administrator

The first time the portal opens on an empty database, it shows **First-time setup**:

- Username: **Admin** (already filled in)
- Password: the one you chose (e.g. `Admin@1984`), typed twice
- Email: optional. Without one, use the account menu → "Change my password" to change it later.

This creates the **Super Admin** account and the starting roles (**Admin**, **Editor**, **Viewer**). The setup screen never appears again.

## 4. Add users

**Administration → User accounts → + Add user**: username, optional email, role and a temporary password.

- People sign in with their **username or email**, and can change their own password from the account menu (top-right).
- **🔑** sends a reset email (if the user has an email) or sets a new password (username-only users).
- **⛔** disables an account immediately; **🗑** removes it.

**Administration → Roles & permissions** (Super Admin only): for each app choose **View / Add / Edit / Delete**, and optionally hide tabs (e.g. hide *Invoices* from Lab Inventory for some staff).

## 5. Move the data from the old apps

**Administration → Data migration** (Super Admin only). For each old app:

1. **Load from old database** (reads it live, read-only), or **Load export file** (the `.json` exported from the old Firebase console).
2. Check the summary and the notes. For Lab Inventory, check the supplier matching.
3. **Copy into portal.** The screen then confirms that every record arrived.

It can be run again at any time, for example just before switching over, to pick up anything typed into the old apps meanwhile. Records keep their identity, so nothing is duplicated, and anything already created in the portal is left alone.

What the migration fixes on the way:

- **Mobile numbers:** converted to WhatsApp format. 323 Loyalty numbers and 442 logged messages used `9620…`, which WhatsApp rejects.
- **Referral:** a price of 0 becomes "not offered". Tests keep their real names; hyphens are no longer shown as dots.
- **Suppliers:** merged into one list, including names spelled differently, such as تكنولوجيا الحياة / تكنولوجيا الحياه.
- **Loyalty:** entries with strange expiry dates, or a missing profile, are listed under Loyalty → **Needs review**. Profiles found only in the older patient list are added as *archived*.
- **Invoice files:** copied from the old database.

**After switching over**, lock each old database so nobody keeps typing into it: in each old project → Realtime Database → Rules:

```json
{ "rules": { ".read": true, ".write": false } }
```

(Set `.read` to `false` too once you no longer need to re-run the migration.)

## 6. Backups (Administration → Backup & restore, Super Admin only)

- **Back up now** saves the whole database (all apps, roles, users, audit trail) as one `.json` file, named with the date and time.
  It downloads to your computer and, if set up, is also saved in a Google Drive folder.
- **Restore** reads a backup file, shows what is in it, lets you tick what to restore, and asks you to type `RESTORE`.
  A safety backup of the current data is downloaded first (`…_before_restore.json`), so a restore can always be undone.
  App data is replaced with the backup; the audit trail only gets missing entries back; user accounts in the backup are put back and newer accounts are kept.
- Backups contain customer names and phone numbers: keep them private. Passwords are not in the database, so they are never in a backup.
- Files kept in Firebase Storage (only if you use Storage for invoice files) are not part of the database and not in the backup.

### Setting up Google Drive (optional, about 5 minutes)

1. Open <https://console.cloud.google.com> and pick the project **biosensesportal** (your Firebase project).
2. **APIs & Services → Library**: search **Google Drive API** and click **Enable**.
3. **Google Auth Platform → Branding** (or "OAuth consent screen"): app name "BioSenses Portal", your email as support and developer contact.
   Under **Audience**, choose **Internal** if you use Google Workspace; otherwise **External** and click **Publish app**
   (the portal only asks for access to files it creates itself, which needs no Google review).
4. **Clients → Create client → Web application**. Under **Authorized JavaScript origins** add your site address, for example
   `https://YOUR-GITHUB-NAME.github.io`. Click **Create** and copy the **Client ID** (it ends with `.apps.googleusercontent.com`).
5. In the portal: **Administration → Backup & restore → Google Drive → Set up**, paste the Client ID, choose a folder name, **Save**.
6. The first time you back up to Drive, a Google window asks you to sign in and allow access. The folder is created in that Google account's Drive.

## 7. Leaves & Overtime, Performance Review, Acculab

**Give access first:** in Administration → Roles & permissions, tick the new modules for each role
(**Leaves & Overtime**: View + Add + Edit + Delete so people can manage their own requests; **Performance Review**: View;
**Acculab**: View). The Super Admin always sees everything. Then publish the latest `database.rules.json`.

**Leaves & Overtime**
- Everyone sees only their own requests and can change or cancel them while they are Pending. Approved or rejected requests are locked.
- Only the Super Admin approves or rejects (one by one or several at once, with a comment) and sees everyone's requests.
  The number waiting is shown on the menu item.
- Leave days are counted automatically: weekend (Friday and Saturday by default) and public holidays are skipped, half days count 0.5.
- Balances per year: annual entitlement 14 days, 21 after 5 years of service (from the start date), sick leave 14 days; all editable.
- Overtime: hours (past midnight allowed, minus breaks), day type, rate (×1.25 working day, ×1.5 weekend/holiday),
  paid-equivalent hours, and an amount in JOD when an hourly rate is set for the person.
- Balances & settings (Super Admin): start dates, own entitlements, hourly rates, rules, leave types and public holidays.

**Performance Review (360)**
- The Super Admin keeps the core values, creates a cycle, picks participants from the portal users, then opens it.
- Every participant reviews themselves and every other participant on each core value: rating + written justification (required).
- Only the Super Admin sees results: peer average per value, self vs peers, overall score (peers only; can be adjusted with a reason),
  strengths, development areas, rank, trend vs last cycle and every justification with its reviewer. Export to Excel or print to PDF.

## Folder structure

```
index.html              Portal page (login, top bar, routing)
core/                   Shared code used by every app
  firebase.js           Firebase project settings and helpers
  session.js            Sign-in, first-time setup, roles and permission checks
  app.js                Login screens, top bar, routing between apps
  table.js              Data table: search, filters, sorting, paging, export
  importer.js           Excel/CSV import with column matching and preview
  ui.js                 Forms, modals, toasts, tabs, badges
  store.js              Audit trail and record stamps (who/when)
  util.js               Dates, money (JOD), phone numbers, etc.
  theme.css             One look for all apps
apps/<app>/index.js     One folder per app (home, referral, loyalty, inventory, communication, admin)
apps/admin/transforms.js  Converts each old database to the new structure
apps/admin/backup.js      Backup now (computer / Google Drive) and restore
apps/hr/                  Leaves & Overtime
apps/review/              Performance Review (360)
apps/rnd/                 Page for apps on their own website (R&D Portal, Acculab)
database.rules.json     Realtime Database security rules
storage.rules           Storage rules (invoice files)
assets/                 Logo and card images
```

Data in the database: `users`, `roles`, `uidIndex`, `loginIndex`, `setup` (accounts) and `apps/<app>/…` (app data, audit trail, migration history).

### Adding another app later

1. Create `apps/<name>/index.js` exporting `mount(element)` (return a clean-up function).
2. Add it to `APPS` in `core/app.js` and to `MODULES` in `core/session.js`. It then appears in the role editor.
3. Add `"<name>": { ".read": …, ".write": … }` under `apps` in `database.rules.json`, copying an existing app's lines.

## Notes

- **WhatsApp:** messages open in WhatsApp (web or app) with the text ready; you press Send there. No paid API and no secret keys are used.
- **Permissions:** the database rules check View for reading, and Add/Edit/Delete for writing. The finer split between Add, Edit and Delete, and hidden tabs, is enforced by the screens. Storage rules cannot read roles, so any signed-in user may open invoice files directly.
- **Audit trail:** every add, change, delete, import, export and migration is recorded with who and when (Administration → Audit trail).
