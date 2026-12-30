# Shortlink developer guide

[Project overview](../README.md) · [Local setup](#run-locally) · [API](#check-the-api) · [Operations](#admin-dashboard) · [Testing](#test)

Run commands from the repository root, where `pom.xml` and `mvnw` live.

## Where to start in the Java code

Follow one link through the application. For a request with `"customCode":"course_recommendation"`, start at [`ShortLinkController.create`](../src/main/java/com/example/shortener/link/ShortLinkController.java). Step into [`ShortLinkService.create`](../src/main/java/com/example/shortener/link/ShortLinkService.java) to see how the service chooses between a custom code and a generated one. [`ShortLinkRepository.insertIfCodeAvailable`](../src/main/java/com/example/shortener/link/ShortLinkRepository.java) stores the link. When someone opens `/r/course_recommendation`, start at the controller's `redirect` method.

| If you want to know… | Start here | Check your understanding |
| --- | --- | --- |
| Which inputs are allowed? | [TargetUrlValidator](../src/main/java/com/example/shortener/link/TargetUrlValidator.java) checks the destination. [ShortCode](../src/main/java/com/example/shortener/link/ShortCode.java) checks the alias. | [LinkValidationIntegrationTest](../src/test/java/com/example/shortener/link/LinkValidationIntegrationTest.java) checks error positions and the size of the encoded redirect. |
| What happens if both the target and the code already exist? | The repository checks for an active target belonging to the signed-in account first. Aliases are globally unique. A matching target raises `DuplicateTarget`. An empty insert result means the code was taken. | [ShortLinkIntegrationTest](../src/test/java/com/example/shortener/link/ShortLinkIntegrationTest.java) covers precedence. [LinkStorageIntegrationTest](../src/test/java/com/example/shortener/link/LinkStorageIntegrationTest.java) covers simultaneous requests. |
| When does a link expire? | [LinkLifetime](../src/main/java/com/example/shortener/link/LinkLifetime.java) converts the duration to minutes. PostgreSQL adds them to the transaction start on creation and the update statement time on renewal. A zero duration represents `never` and becomes SQL `NULL`. | [OwnerLinkIntegrationTest](../src/test/java/com/example/shortener/link/OwnerLinkIntegrationTest.java) follows expiry, renewal and deletion. The deletion trigger clears the destination and keeps the code reserved. |

**Changing the lifetime limit** requires updating `LinkLifetime.MAX_DAYS` and `maximumDays` in [durationPicker.js](../src/main/resources/static/shared/durationPicker.js). The browser validates input before contacting the server. [BrowserIntegrationTest](../src/test/java/com/example/shortener/link/BrowserIntegrationTest.java) checks both limits in minutes, hours and days. Keep the independent expectations in `LinkLifetimeTest`, `ShortLinkServiceTest`, `OwnerLinkIntegrationTest` and `google-test.js` in sync with the approved policy and the [expiry instructions](#expiry-deletion-and-qr-codes).

[`GoogleLogin`](../src/main/java/com/example/shortener/security/GoogleLogin.java) validates the Google identity. [`OwnerRepository`](../src/main/java/com/example/shortener/security/OwnerRepository.java) finds or creates the associated account in a single PostgreSQL statement. [`UserSession`](../src/main/java/com/example/shortener/security/UserSession.java) tracks its UUID and absolute deadline. [`SessionController`](../src/main/java/com/example/shortener/security/SessionController.java) reports status and handles sign-out.

For the dashboard, start at [`AdminService.getOverview`](../src/main/java/com/example/shortener/admin/AdminService.java). It combines three sources.

| Source | What it contributes |
| --- | --- |
| [`AdminRepository`](../src/main/java/com/example/shortener/admin/AdminRepository.java) | One PostgreSQL query maps the active, expired and deleted counts directly to `LinkStatistics`. |
| [`RequestStatistics`](../src/main/java/com/example/shortener/admin/RequestStatistics.java) | Request counts by route and errors. `TrafficHistory` builds the chart. [`RedirectLatency`](../src/main/java/com/example/shortener/admin/RedirectLatency.java) reads percentiles for successful redirects. |
| [`SystemMetrics`](../src/main/java/com/example/shortener/admin/SystemMetrics.java) | JVM, CPU and connection pool measurements, code collisions and shared lookups. |

Run `./mvnw dependency:tree` to inspect the dependencies managed by Spring Boot. The Web MVC starter excludes Tomcat's WebSocket module because Shortlink uses ordinary HTTP requests and redirects.

## Where to start in the frontend

Spring serves [`static/index.html`](../src/main/resources/static/index.html) directly. The browser loads native ES modules and CSS. There is no Node build step. Start with [`app.js`](../src/main/resources/static/app.js) to see which callbacks connect the views.

| Directory under `src/main/resources/static/` | Responsibility |
| --- | --- |
| `core/` | HTTP defaults, session lifetime, credentials and navigation between views |
| `design/` | Light and dark theme tokens, typography, layout and reusable controls |
| `features/shortener/` | URL form, alias editor, sign-in draft and result |
| `features/links/` | Link API, list, validation and the edit, renewal, QR and delete dialogs |
| `features/authentication/` | Google sign-in, sign-out and role-aware navigation |
| `features/admin/` | Monitoring, with the dashboard renderer, charts and stylesheet loaded on demand |
| `shared/` | Field feedback, date formatting, clipboard, duration picker and web URL checks |
| `assets/` | Static artwork |

For a visual change, start with [`tokens.css`](../src/main/resources/static/design/tokens.css). The cascade order is `tokens → base → layout → components → features → states`. Use `.button.button--primary` for the main action, `.button.button--outline` for a secondary action and `.button.button--danger` for destructive confirmation. A disabled action can be unavailable for the lifetime of a link. Call `setBusy` only while work is in progress.

Keep feature imports out of `core/` and `shared/`. The shortener can reuse the API, validation and display functions in `features/links/`. The entry point connects the views through callbacks. The [frontend architecture test](../src/test/java/com/example/shortener/FrontendArchitectureTest.java) checks literal imports, module reachability and cycles. Run it with `./mvnw -Dtest=FrontendArchitectureTest test`. The [browser tests](#browser-test) exercise the rendered states.

## Run locally

Use JDK 25, Docker with Compose, Python 3, OpenSSL and unzip. Start Docker Desktop and run these commands from the directory containing `pom.xml`.

```sh
./setup-local.sh
# On first setup, import the web client described below.
python3 setup-google.py /path/to/client.json
SPRING_PROFILES_ACTIVE=local ./mvnw spring-boot:run
```

Setup starts PostgreSQL 17 on port 5432, creates the roles and generates three private password files under `.secrets/`. Repeating it reuses those files and the existing `pgdata_hardened` volume. Follow [the upgrade steps](#update-the-database-container) if you have an older `pgdata` volume. Keep this directory out of Git and shared archives.

Open [localhost:8080](http://localhost:8080), sign in with Google and select **New link**. Each account gets a private **My links** page. For an existing installation, review [the migration](#upgrading-from-a-single-owner) before starting the new version.

### Update the database container

Compose and the tests share a pinned [Docker Hardened PostgreSQL 17 image](../compose.yaml).
Both run as the operating system user `postgres`, drop Linux capabilities and bind the
database port to loopback. If the registry requests authentication, follow the
[Docker registry sign-in instructions](https://docs.docker.com/dhi/get-started/).

**Switching from the original PostgreSQL 17 image.** The data directory and the
numeric user ID changed. The new image uses its own volume, `pgdata_hardened`.
Keep the original `pgdata` volume, the old Compose file and `.secrets/` for rollback.
Stop the app and leave the original database running. Create and inspect the
backup from the same Compose project directory.

```sh
umask 077
backup=$(mktemp "$HOME/shortlink.XXXXXXXX")
docker compose exec -T db pg_dump -Fc -U shortener -d shortener > "$backup"
docker compose exec -T db pg_restore --list < "$backup"
```

Check the exit status and archive table list. Confirm your backup can be restored
on an isolated instance before removing the original container. A dump contains
private data and executable SQL. Restore only a trusted archive you created.
With the new Compose file in place, run these commands in the same shell.

```sh
docker compose rm --stop db
./setup-local.sh --restore "$backup"
```

Setup creates the roles, restores into an empty database in one transaction,
checks ownership and sets the passwords. It refuses a second import into a populated
database. When the old volume exists, ordinary setup stops if the new database is
empty. Compare user and link counts, permissions and a known redirect before
allowing writes. To roll back before accepting writes, remove the new container with
`docker compose rm --stop db`, restore the previous Compose file and run
`docker compose up -d db` to start the old database with its original volume.
Never run `docker compose down --volumes` on data you want to keep.

**Later updates on the same volume layout.** Back up first, stop the app,
remove only the database container with `docker compose rm --stop db` and run
`./setup-local.sh` again. Major PostgreSQL upgrades require a separate migration.

### How database access is checked

1. The database administrator runs [roles.sql](../db/roles.sql) through `./setup-local.sh`. The script creates missing accounts and limits their privileges. It stops before setting passwords if a login is disabled, either account belongs to another role, or table ownership is unexpected. Only the original pair of administrator-owned tables from before the `users` table existed is transferred automatically.
2. Flyway signs in as `shortener_migrator` to create or upgrade the tables in `public`. The migrations grant the application access to specific columns.
3. At startup, [DatabaseAccessCheck](../src/main/java/com/example/shortener/database/DatabaseAccessCheck.java) checks the web application's own connection. [DatabaseAccessRepository](../src/main/java/com/example/shortener/database/DatabaseAccessRepository.java) reads PostgreSQL's effective permissions. For example, `shortener_app` may insert a destination but may never update it. Missing or extra permissions on the three tables stop startup.

If a check fails, inspect the named account, table or columns with the database administrator. When changing the intended permissions, add a new Flyway migration and update the matching expectations and tests. Existing migrations retain their checksums.

### Google sign-in

1. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), configure the application and audience. Every verified account admitted by the provider can create links. Review the audience before exposing the service and follow [Google’s user data policy](https://developers.google.com/terms/api-services-user-data-policy).
2. Under **Clients**, create a **Web application** client. Register exactly `http://localhost:8080/login/oauth2/code/google` as an authorized redirect URI. The server handles login, so no JavaScript origin is needed.
3. Download the client JSON to a private location outside the repository. From the project root, run the following with Python 3, replacing the two sample values.

   ```sh
   python3 setup-google.py --project YOUR_PROJECT_ID /path/to/client.json
   ```

4. Restart Spring Boot with the local profile. Open **http://localhost:8080** using that exact hostname so the callback receives the login cookie. Choose **Sign in → Continue with Google**. Confirm the correct account and review the requested permissions. Keep the original JSON private and remove unneeded download copies.

The importer writes `app.google.client-secret` and `app.google.client-id` under `.secrets/config/` with mode `0600`. It refuses to overwrite either file. Without a client ID, Google login is disabled and the app can only serve existing redirects and public pages. For deployment, register a matching HTTPS callback under the configured `PUBLIC_BASE_URL`.

Spring Security uses the OpenID Connect authorization code flow with PKCE, state and nonce. The scopes are `openid` and `email`. A single-use, five-minute login cookie is limited to the callback path. A nonempty subject and verified email are required. [Google’s subject claim](https://developers.google.com/identity/openid-connect/openid-connect) identifies the account. A new subject receives a new UUID and the default role `USER`. A returning subject keeps its UUID, links and role even when its email changes. The database refreshes the email and last login. The app never saves the provider tokens in the session. It issues a session cookie only after storing the verified account.

The owner session lasts 15 minutes. **My links** lists the latest 20 links first. **Load more** continues from the last code using creation time and code as a stable ordering. **Copy** copies the complete short URL. The list hides destination queries and fragments. A valid unsent URL, alias and expiry choice may be kept in this tab's session storage during the Google redirect. The app removes the draft on return and only restores it within five minutes. **Sign out** revokes the app session and clears the list. It leaves the Google account signed in at Google.

Opening the home page with an active owner session takes you to **My links**. **New link** opens the editor. If you sign in with an unsent URL, the editor keeps your draft until you choose **Shorten link**. Tabs recheck the server on return and on sign-in or sign-out notifications. These notifications carry no credentials or link data.

Start a fresh Google sign-in in each browser profile and finish it in that profile. Signing out of one browser leaves other browsers signed in until their own sessions end. Each pending attempt has its own state and a separate, single-use callback cookie. The server rotates through 32 cookie names to bound cookie size for repeated, abandoned attempts. Starting a second sign-in in another tab leaves the first one valid. Returning to a used callback, restarting the server or waiting more than five minutes requires a fresh sign-in. Use the home page to reopen the app.

With the server bound to `127.0.0.1` and the public URL set to HTTP on `localhost`, Shortlink names its cookies `ShortlinkLocal` and `ShortlinkLocalLogin-…`. Safari on macOS rejected the `__Secure-` prefix on this local HTTP origin in testing. Both cookies still use `Secure` and `HttpOnly`. HTTPS deployments retain the `__Secure-` prefix.

### Custom aliases

Choose **Alias** and enter the part after `/r/`. For example, `course_recommendation` creates `/r/course_recommendation`. Leave the field empty for a random eight-character code. The alias is public and case-sensitive. Use 1 to 64 ASCII letters or digits, with hyphens and underscores allowed inside. Start and end with a letter or digit.

Creation accepts an optional `customCode` in `POST /api/links`. For example, send `{"targetUrl":"https://example.org/courses","customCode":"course_recommendation"}`. Omit `customCode` to generate a code. A signed-in owner also gets an availability check while typing. The primary key decides who gets a code on save. Expired and deleted codes stay reserved so a previously shared URL or QR code cannot point to a different destination.

### Reusing a short link

Choose **Shorten link** with a URL you have already shortened to see the latest active short link and copy it again. The original title and expiry stay unchanged. To edit them, open **My links**. Deleted and expired links do not block a new link. Existing duplicates keep working.

To reuse an expired alias, sign in and submit its original URL and alias. Choose **Renew link**, review the duration and confirm. The link and its QR code then work again. If another link to that destination is already active, Shortlink shows the active URL for copying and leaves the expired link unchanged.

Shortlink compares the complete stored URL after ASCII encoding, including the query and fragment. Two users can shorten the same destination independently. A duplicate response only ever references the requesting user’s own link.

### Private link titles

After Google sign-in, open **My links** and select **Add title** or the pencil beside an existing title. Save an empty field to remove a title. Editing the title keeps the short URL, destination, expiry and QR code unchanged.

Titles are optional and unique per owner. Use one line of up to 80 Unicode code points. Shortlink normalizes to NFC, trims spaces and collapses runs of spaces. PostgreSQL compares titles with `lower()`, so `Spring Demo` and `spring  demo` conflict. An expired link keeps its title until you rename it, clear it or delete the link. Multiple untitled links are allowed.

The editor checks availability after a pause in typing. A unique index enforces the same rule on save, even across tabs. A signed-in owner can include `"title":"Spring Demo"` in `POST /api/links`.

### Filter links by expiry

The standalone clock and paging suite targets Node.js 24 with `node src/test/resources/static/linkStateTest.js`. The [Chrome dashboard test](#browser-test) runs the same suite plus the DOM scenarios. It targets current Chrome or Chromium (tested on Chrome 159), including Promise.withResolvers and checkVisibility. It checks each filter before, at and after expiry, including a backward server clock correction. Blocked clicks must preserve the scheduled retry after a failed time check.

Deploy the API before the browser assets. `GET /api/config` returns the public origin, `linkPageSize` and `expiringSoonDays`. The same settings drive pagination, the database filter and the browser's deadline checks. The browser rejects invalid limits and offers a retry.

`GET /api/links` accepts one `status` for your undeleted links.

- `all` (default)
- `active` includes permanent and unexpired links.
- `expiring-soon` covers the next 168 hours, including across DST.
- `expired` includes the deadline.

Pages are live. Each request evaluates the filter at its own database time, returned as `serverTimeMillis` (Unix milliseconds). Results are ordered by creation time and then code, both descending. Pass `next` as the exclusive `before` cursor with the same filter until `next` is null. A newer link that expires between requests can be above the cursor. Restart without `before` to see it.

`LinkStatusFilterIntegrationTest` verifies owner isolation, expiry boundaries and cursor behavior when a link changes status between requests.

Focused lists refresh each minute outside edits. After page three, reselect the filter to refresh. Local expiry uses elapsed time since the server sample. Older unfiltered responses without a database timestamp use the midpoint of the HTTP Date’s one-second interval at zero network delay. Filtered pages require database time. Hiding the library releases the accumulated page codes. A device clock change triggers a fresh read. If it fails after sleep, the list warns that deadlines may be stale until the next successful read. A backward server correction can move an existing row outside the seven-day window. The browser hides it until it enters the window again. The server always enforces expiry.

A saved edit or deletion is confirmed alongside any stale list warning. If saving reloads the current filter, a failed read keeps both messages. A successful reload clears the warning and confirms the edit. Switching filters clears the previous messages. If both refresh and pagination fail, **Retry older links** retries only the next page. The stale warning remains until the visible list refreshes.
Each page sorts its own deadlines. A min-heap tracks the next event across pages, with one timer for the entire list. Reading the next deadline takes constant time. Updating the heap takes at most logarithmic time in the number of pending pages. The scheduler counts hidden rows as visibility changes, so showing an empty list message never searches through expired rows. A backward clock correction rebuilds the schedule because previously expired links can become active again.

#### Retry timing

HTTP 429 pauses list reads for at least the delay in `Retry-After`, including delays longer than five minutes. The client accepts whole seconds or a standard GMT date relative to the server's `Date`. An unusable value (including an empty header or a date without server time) falls back to five minutes. A missing header uses exponential backoff from two to sixty seconds. Throttled reads recover at the cooldown deadline without waiting for the regular one-minute poll.

**Sleep recovery.** After sleep, a same-origin HEAD request bypasses the browser cache. When inferring elapsed time from whole-second HTTP dates, the client allows one extra second of uncertainty for relative delays. The original monotonic deadline remains an upper bound on the wait. Without a reliable server time, only the monotonic clock counts toward the delay.

**Monitoring.** Ten HTTP 429 responses in five minutes trigger the `http_429` log and [alert](#security-alerts). The test `SecurityAlertsTest.onlyThrottlingTriggersAnAlert` checks the log and a local receiver. An invalid filter (400) alone produces no alert. Verify external delivery separately. See [metrics](#local-health-and-metrics) for HTTP errors and `shortlink.list` by filter.

#### Upgrading from V10

V11 builds `short_links_owner_expiry_idx` concurrently so writers can continue. Keep the adjacent `.sql.conf` file with the migration. Only V11 runs outside a transaction. For a separate Flyway job set `flyway.postgresql.transactional.lock=false` and use a direct or session-pooled PostgreSQL connection. Spring Boot already sets the corresponding session lock. The [V10 upgrade precautions](#upgrading-from-a-single-owner) still apply to older installations.

Monitor `pg_stat_progress_create_index` and allow time for older transactions to finish. If the build fails, stop concurrent migration jobs and inspect `pg_index.indisvalid` and `indisready` for the named index. Have the database owner remove an invalid leftover with `DROP INDEX CONCURRENTLY public.short_links_owner_expiry_idx` outside a transaction. Review any failed Flyway history entry and resolve it before retrying. Verify both flags and run Flyway validation after recovery.

V11 replaces the transactional draft from this PR. If a preview database already applied that draft, its checksum differs. Recreate disposable previews or plan a reviewed reconciliation against a backup before upgrading a persistent preview. Never disable checksum validation.

#### Reproduce filter query plans

Run `psql -X -d <disposable_database> -f docs/filter-plans.sql` from the project root.
The [fixture](filter-plans.sql) measures the inner selection of `findRecentLinks` for
`expiring-soon`. It uses temporary tables and rolls back. Each owner has 100,000 links.
Owners 1 and 2 have only permanent and expired links respectively. All links for owner 3
are due in one hour. Only the oldest 30 are due for owner 4. Page two follows match 20.
The deep cursor follows match 90,000. A full page reads 21 rows to detect continuation.

These are local PostgreSQL 17.12 execution times in milliseconds. Each case runs one
warm-up with its full plan, then 20 samples with timing per node disabled. The table
shows the discrete 95th percentile with the creation index alone and with the V11
expiry index added. The last column gives the separate maxima of local buffer hits
and reads with both indexes. A local read can be served by the OS cache.

| Owner and page | Plan | Creation only p95 (ms) | Both p95 (ms) | Both max hits / reads |
| --- | --- | ---: | ---: | ---: |
| Dense, first | Custom | 0.013 | 0.016 | 2 / 3 |
| Dense, first | Generic | 0.030 | 13.207 | 4 / 1,420 |
| Dense, second | Custom | 0.025 | 0.032 | 1 / 7 |
| Dense, second | Generic | 0.048 | 12.851 | 5 / 1,423 |
| Dense, deep | Custom | 0.014 | 0.016 | 3 / 6 |
| Dense, deep | Generic | 6.480 | 7.358 | 6 / 1,423 |
| Sparse, first | Custom | 5.513 | 5.553 | 1 / 1,951 |
| Sparse, first | Generic | 6.314 | 0.041 | 4 / 2 |
| Sparse, second | Custom | 0.022 | 0.012 | 5 / 3 |
| Sparse, second | Generic | 5.827 | 0.041 | 3 / 6 |

With both indexes, the generic plan sorted 100,000 matches for the dense first page
but only 30 for the sparse one. The custom plan used creation order and discarded
99,970 rows on the sparse first page. Neither plan wins for every owner. Check
which plans the driver actually uses under the target workload before forcing a
strategy. These forced plans on temporary tables exclude network and concurrent
traffic. The sample p95 cannot establish a production latency guarantee.

#### Concurrent first-page reads

A separate 60-second pgbench run on PostgreSQL 17.12 (ARM64, two CPUs, 768 MiB)
used four clients and two worker threads. It completed 45,972 transactions with
zero errors. Mean latency was 5.220 ms, p95 was 50.011 ms and p99 was 57.525 ms.
The four 15-second intervals ranged from 735 to 783 transactions per second.

To repeat it in a disposable database, use the 400,000-row fixture and both
indexes from [filter-plans.sql](filter-plans.sql) on a shared table. Analyze it
before starting. Run the first-page query with an empty cursor literal, a 168-hour
window and a limit of 21. Randomly select owner 3 or 4 with equal probability
per transaction. Use prepared statements with automatic plan selection and
record individual transaction latencies with pgbench (`-n -M prepared -c 4 -j 2 -T 60 -P 15 -l`).
These figures cover local SQL reads only. They exclude HTTP handling, writes
and deep pagination.

The `shortlink.list` timer measures the repository
call with a single `filter` tag. Allowed values are `all`, `active`, `expired` and
`expiring-soon`. Invalid filter requests are counted separately as HTTP errors.

### Expiry, deletion and QR codes

- Select the clock next to **Shorten link** to set an expiry. Presets apply immediately. For **Custom duration**, enter a whole number of minutes, hours or days and select **Apply**. Choose from one minute through 365 days. Closing the menu discards unfinished edits. **No expiry** is the default for new links.
- In **My links**, select the clock beside a link to change its expiry or renew it. Choose **No expiry** for unlimited access. Timestamps are displayed in the browser's local time zone. Expiry is independent of the 15-minute login session.
- The **QR code** button creates a 512 × 512 PNG locally with ZXing Core. **Download PNG** saves it. The code contains the short URL, so changing its expiry also affects all existing copies. A phone scanning a localhost URL will try to reach that phone. Configure a reachable HTTPS origin before distributing codes.
- The trash button opens a confirmation dialog. **Delete link** permanently clears the destination, title and expiry from the live database. Only the code, owner, creation method and creation/deletion times remain to prevent code reuse. Older backups may still contain destinations and titles. Deleted links cannot be renewed.

The creation endpoint accepts an optional `validFor` string such as `"15m"`, `"24h"`, `"7d"` or `"never"`. The response includes `expiresAt` as a UTC timestamp or null. These management actions require a same-origin Google owner session.

| Method | Path | Result |
| --- | --- | --- |
| POST | `/api/links/code-check` | Send `{"customCode":"course_recommendation"}`. Returns `204` if available, `400` if invalid or `409` if taken. |
| POST | `/api/links/title-check` | Send `{"title":"Spring Demo"}` and optionally `"excludeCode":"aB3kLm9Q"` when editing. Returns `204` if available or `409` if taken. |
| PUT | `/api/links/{code}/title` | Send `{"title":"Spring Demo"}` to rename or `{"title":""}` to clear. Returns the updated link. |
| PUT | `/api/links/{code}/expiry` | Send `{"validFor":"7d"}` to set seven days from now. Returns the updated link or `409 DUPLICATE_URL` if renewal would create a duplicate. |
| DELETE | `/api/links/{code}` | Returns `204` after removal. |
| GET | `/api/links/{code}/qr.png` | Returns a PNG for an active link. |

PostgreSQL checks the deadline during each lookup. Deleted, expired and unknown codes return the same public `404`. A changed link is detached from any ongoing shared lookup. The app keeps no long-lived redirect cache.

### Sessions

`GET /api/session` reports the remaining time, sign-in status and current role. The browser compares a random per-login `viewId` when tabs regain focus and sends it as `X-Session-View` when creating links. A mismatch prevents a stale draft from being saved under a different account. The marker grants no access. `DELETE /api/session` ends the session. Activity never extends the 15-minute deadline.

Session access requires a same-origin browser request over HTTPS or local loopback. The host-only cookie is limited to `/api/` and uses `HttpOnly`, `Secure` and `SameSite=Strict`. Cookies are shared across ports on the same host. Use a dedicated HTTPS host for deployment. Sessions live in one application instance.

### Upgrading from a single owner

Back up PostgreSQL and stop old application instances before applying [V10](../src/main/resources/db/migration/V10__google_account_ownership.sql). The old writer relies on a default owner that V10 removes. Review the Google client audience before restarting. The previous email restriction and shared creation key no longer apply. Retire `app.google.owner-email`, `app.creation-token` and `SHORTENER_CREATION_TOKEN` from your deployment configuration. Keep your Google client ID and secret.

- Accounts already linked to a Google subject keep their UUID, role and links. Previous shared-key links stay with their original recorded owner.
- If the old account was never linked, its links still redirect. No login automatically takes ownership. Have a database operator verify ownership and review title and target conflicts before assigning those rows to a verified existing account. Never infer ownership from a matching email or the order of sign-in.
- New users cannot choose a role or owner in the request. [Admin access](#admin-dashboard) is managed separately.

## Check the API

Follow the [signed-in browser example](../README.md#try-the-api). To check a public redirect without following it, run `curl -i http://localhost:8080/r/spring_notes`.

A new link returns `201`. If the destination already has a matching active link, the API returns `409 DUPLICATE_URL` with its `code`, `shortUrl` and `expiresAt`. Creation and expiry updates take the same PostgreSQL transaction-level advisory lock for the owner and destination. Subsequent statements at `READ COMMITTED` see changes committed while waiting. Only renewing an expired link requires a duplicate check on expiry updates, so owners can still edit active legacy duplicates.

PostgreSQL's primary key and `ON CONFLICT DO NOTHING` settle collisions atomically. The service tries up to five random codes. A requested alias gets one attempt. A matching active destination takes precedence over an alias conflict. A public GET returns `302` with the destination in `Location` and `Cache-Control: no-store` to avoid caching a permanent redirect.

Within one app instance, overlapping requests for the same short code share one database lookup. This keeps a burst of reads for one slow link from taking all the database connections. The service removes the lookup on success, a miss or failure. A successful insert detaches any earlier lookup for that code so the new link works immediately. Distinct codes still use independent queries.

| Control | Behavior |
| --- | --- |
| Creation | `POST /api/links` requires a signed-in, same-origin session. Missing or stale sessions return `401` unless rate limited. The server supplies the owner ID. |
| History | `GET /api/links` and `GET /api/links?before=aB3kLm9Q` require a Google owner session. Each account can only read its own history. The private response includes full target URLs and uses `Cache-Control: no-store`. |
| Quotas | Each account gets 10 creations (one refill every 6 seconds), 30 management requests including history (one every 2 seconds), and 12 availability checks (one per second). Rejected requests share a separate budget of 10, refilling every 6 seconds. Budgets are local to an instance. Exhaustion returns `429` with `Retry-After`. |
| Input | Uncompressed JSON only. Requests over 16 KiB return `413`, including chunked bodies. Target URLs must use HTTP(S), include a host, omit credentials and fit in 2,048 UTF-16 code units. The encoded URL must fit in 4,096 ASCII bytes. |
| Browser | Session, dashboard and session-authorized creation requests include cookies. API requests refuse redirects and time out after 8 seconds. The UI checks the response status, media type, configured origin and exact requested alias or generated eight-character code before displaying a new link. |
| Database | `shortener` handles setup and `shortener_migrator` runs Flyway. The runtime role may register subjects and refresh email and login time. PostgreSQL supplies the user ID and role. Link inserts specify an owner. Only title, expiry and deletion time are editable. A trigger clears private fields on deletion. The runtime role cannot reassign a link, rewrite a subject, grant roles, delete rows or access Flyway history. |

Percent-encoding can expand a short Unicode path. The server checks the encoded URL before inserting a row, leaving room for other headers alongside `Location`. Existing links are unchanged.

For DNS names, use ASCII or Punycode. Each label between dots can contain up to 63 bytes. The full name can contain up to 253 characters including the separators, plus an optional final root dot. These limits follow the [DNS wire format](https://www.rfc-editor.org/rfc/rfc1035.html#section-2.3.4). The port, path, query and fragment are excluded. Numeric hosts must fit an IPv4 address. IPv6 literals must be bracketed and omit the network interface, such as `%25en0`. A numeric overflow or a scoped IPv6 address returns `400 INVALID_HOST` before insertion. Validation runs locally without resolving the host or visiting the destination.

If a browser cannot parse an older destination, **My links** shows **Destination unavailable** on that row. The rest of the page loads as usual. The owner can still delete the link. The fallback never displays the raw URL or its query string.

For a deployment, use an HTTPS origin in `PUBLIC_BASE_URL`. If you only share redirects, expose only `/r/` through the proxy and keep creation local. Set HSTS at the HTTPS endpoint. The application sets it on direct HTTPS requests. The in-memory quotas reset on restart and apply separately to each instance. For multiple instances, enforce a shared limit at the proxy.

For deployment, provision roles with `db/roles.sql` as the database administrator first. Run the migrations from `src/main/resources/db/migration` as `shortener_migrator` in a separate deployment job using the [V11 lock settings](#upgrading-from-v10). Start the web process with `SPRING_FLYWAY_ENABLED=false`, `app.google.client-id`, `app.google.client-secret`, `PUBLIC_BASE_URL`, `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME=shortener_app` and `SPRING_DATASOURCE_PASSWORD`. Keep the migration password in the deployment job. If Spring Boot runs the migrations itself, leave Flyway enabled and also supply `SPRING_FLYWAY_USER=shortener_migrator` and `SPRING_FLYWAY_PASSWORD`.

## Admin dashboard

With an authorized Google session, select **Admin** in the header or open [System overview](http://localhost:8080/#admin). The dashboard refreshes every 15 seconds while visible. The refresh button requests a new snapshot. The dashboard reads `GET /api/admin/overview` on the app origin. It never connects to the Actuator port.

Every new account starts as `USER`. An operator with access to the database must independently verify the intended Google subject before a grant. In a private `psql` session as the database operator, enter the verified subject at the prompt. Confirm that the returned row matches the intended account. Use the same statement with `role = 'USER'` to revoke access. The application rechecks this role for every dashboard read, including active sessions.

```sql
\prompt 'Verified Google subject: ' subject
UPDATE public.users SET role = 'ADMIN'
WHERE google_sub = :'subject' AND last_login_at IS NOT NULL
RETURNING id, role;
```

The runtime role cannot grant itself these privileges. Anonymous requests receive `401`, ordinary users receive `403`, and admins see totals across all accounts. The dashboard never grants access to other users’ libraries or private link actions.

- The link inventory counts active, expired and deleted rows in PostgreSQL. Redirects count successful GET redirects, including repeat visits and bots.
- HTTP totals, 4xx and 5xx percentages, endpoint timings and error codes cover the link API and redirects since startup. The denominator is all requests to those routes. Dashboard refreshes, static assets and session checks are excluded.
- The traffic chart shows up to 30 minutes in memory, including the current partial minute. The 15m and 30m buttons change only the chart. A restart or a missed sampling interval resets this history.
- P50, P95 and P99 describe recent successful redirects. A dash indicates no available sample. Shared lookups count requests that joined an in-flight lookup. Collisions count generated codes already in use.
- The API sends `heapUsed` and `heapMax` in bytes and `cpu` as a fraction. The browser converts these to MiB and percent. `timestamp` and `traffic[].time` are epoch milliseconds. Latency percentiles and request averages are milliseconds.
- Runtime values show JVM heap, live threads, process CPU and the HikariCP pool. The panel requires a successful role and inventory query. If the database is unavailable, the API fails closed and the dashboard clears its values.

## Security alerts

[SecurityAlerts](../src/main/java/com/example/shortener/security/SecurityAlerts.java) checks
five one-minute samples per application instance. Review the thresholds against
normal traffic across all accounts before deployment.

| Signal | Fires at or above | First response for the on-call operator |
| --- | --- | --- |
| `login_failures` | 5 failed Google logins in 5 minutes | Check the logged failure stage and provider status. Deliberate consent cancellation is excluded. |
| `http_401` | 10 unauthorized responses in 5 minutes | Check expired sessions and browser cookie settings. |
| `http_429` | 10 rate-limited responses in 5 minutes | Check traffic and client retry delays before adjusting quotas. |

The app records `FIRING` on entry and `RESOLVED` when counts fall below the
threshold. Each transition is logged once. With no receiver configured, only
the local log receives alerts. The counter `shortlink.login.failures` and the
existing HTTP timers contain no account or destination labels.

For delivery, provision `app.security-alert-webhook` through a secret store or
the environment variable `APP_SECURITYALERTWEBHOOK`. Use an approved HTTPS
endpoint. Plain HTTP is limited to `127.0.0.1` for local receivers. Treat the
entire URL as a secret. The receiver must accept JSON POSTs like this one.

```json
{"signal":"http_401","status":"FIRING","count":10,"threshold":10,"windowMinutes":5}
```

Return HTTP 2xx within two seconds. Redirects are refused. A failed delivery
leaves a redacted error and retries the latest pending state once per minute.
Deduplicate by service instance, signal and status. A newer state supersedes
an undelivered one. Restarting the instance clears counters and pending notices.

Run `./mvnw -Dtest=SecurityAlertsTest,GoogleLoginIntegrationTest,ObservabilityIntegrationTest test`
to verify counting, delivery, retries and recovery with local fixtures. Before
releasing, the on-call operator should verify both states at an approved test
destination on the deployment route and record their timestamps. Escalate
unexpected activity to the service owner. Never include credentials in a ticket.

## Local health and metrics

The `local` profile starts a separate, read-only Actuator listener on `127.0.0.1:8081`. The app stays on port 8080. The management listener is disabled by default outside this profile. Local processes can read the metrics without signing in. Keep port 8081 out of reverse proxies, tunnels and port forwarding.

Run these commands while Shortlink is running.

```sh
metrics=http://127.0.0.1:8081/actuator/metrics
curl -fsS http://127.0.0.1:8081/actuator/health
curl -fsS "$metrics"
curl -fsS "$metrics/jvm.memory.used?tag=area:heap"
curl -fsS "$metrics/hikaricp.connections.active"
curl -fsS "$metrics/hikaricp.connections.pending"
```

HikariCP measures the application's database connection pool. Use `hikaricp.connections.max` for its capacity. PostgreSQL CPU usage and query plans need separate database monitoring.

Micrometer records each HTTP request once, including early rejections in the security filter. Use the route template, HTTP method, status and optional application error code to select a series. The following example creates one sample with a read-only request.

```sh
curl -fsS http://127.0.0.1:8080/api/config
curl -fsS "$metrics/http.server.requests"
curl -fsS "$metrics/http.server.requests.percentile?tag=uri:/api/config&tag=method:GET&tag=status:200&tag=phi:0.95"
```

The HTTP timer reports a count, total time and maximum in seconds. Select one series and one `phi` value for a rolling percentile (`0.5`, `0.95` or `0.99`). The metrics endpoint sums matching gauges, so a combined percentile across routes is meaningless. For a status rate over an interval, divide the change in that status count by the change in the total request count for the same route and method.

After a matching request, inspect a status or error with these filters. An unseen series returns `404`. Responses without an application error code use `error_code=none`, including malformed JSON.

```sh
curl -fsS "$metrics/http.server.requests?tag=method:POST&tag=uri:/api/links&tag=status:400"
curl -fsS "$metrics/http.server.requests?tag=status:400&tag=error_code:INVALID_SCHEME"
curl -fsS "$metrics/http.server.requests?tag=uri:/r/%7Bcode%7D&tag=status:302"
```

The redirect label is always the template `/r/{code}`. HTTP metrics omit individual short codes, target URLs, credentials and query strings. Data stays in memory and resets on restart. No external metrics service is required.

## API errors

Application errors use `application/problem+json`. Match the HTTP status and the stable `errorCode` field. The human-readable `detail` can change.

The form groups related corrections into a single hint and highlights one place to start. It keeps the original link editable and leaves numeric diagnostics out of the message.

When the validator can locate the error, `position` counts from 1 in UTF-16 code units in the submitted URL. Length errors include `actualLength` and `maxLength` in UTF-16 units for the URL, ASCII characters for hosts and labels, or bytes for the encoded URL. Error responses omit the submitted address and any credentials it contains.

| HTTP | `errorCode` | Meaning |
| --- | --- | --- |
| 400 | `INVALID_URL` | The target is missing, blank or otherwise malformed. |
| 400 | `INVALID_LINK_STATUS` | Supply one supported status or omit it. |
| 400 | `INVALID_EXPIRY` | The lifetime is invalid, out of range or missing from an expiry update. |
| 400 | `INVALID_CODE` | The supplied alias is empty or malformed. When available, `position` gives the first invalid character in the alias, counting from 1. |
| 400 | `INVALID_TITLE` | The title is too long, contains disallowed characters or is missing from a title update or check. |
| 400 | `INVALID_HOST` | The host is missing or invalid. |
| 400 | `HOST_TOO_LONG` | The host exceeds 253 characters excluding the optional root dot. |
| 400 | `DOMAIN_LABEL_TOO_LONG` | One part of the domain exceeds 63 bytes. |
| 400 | `INVALID_PORT` | The explicit port is empty, non-numeric or outside 1–65535. |
| 400 | `INVALID_SCHEME` | The URL must start with `http://` or `https://`. |
| 400 | `INVALID_USER_INFO` | The URL contains user information before the host. |
| 400 | `URL_TOO_LONG` | The input exceeds 2,048 UTF-16 code units. |
| 400 | `ENCODED_URL_TOO_LONG` | The encoded destination exceeds 4,096 bytes. |
| 401 | `SIGN_IN_REQUIRED` | Sign in with Google or refresh a stale session. |
| 404 | `LINK_NOT_FOUND` | The short code is malformed or unknown. |
| 409 | `DUPLICATE_CODE` | The alias is reserved. Only a signed-in owner submitting the exact original destination and alias for an expired link receives `expiredAt` on creation. Renewal requires a separate expiry update. |
| 409 | `DUPLICATE_TITLE` | Another link in this account already uses this title. |
| 409 | `DUPLICATE_URL` | An active short link already exists for this destination. The response includes the existing short URL. |
| 429 | `RATE_LIMIT_EXCEEDED` | The request quota is exhausted. Wait the number of seconds in `Retry-After`. |
| 503 | `DATABASE_UNAVAILABLE` | A database resource failed or the query timed out. |
| 500 | `CODE_GENERATION_FAILED` | All five candidate codes were already taken. |
| 500 | `INTERNAL_ERROR` | Another unexpected failure occurred while processing a link. |

These 5xx responses include an `errorId` that matches the server log. For older clients, `ENCODED_URL_TOO_LONG` also includes `"code": "target_url_too_long"`. On successful creation, `code` is the chosen alias or generated short code. Handle responses without `errorCode` by status, including malformed JSON, unsupported methods, oversized bodies and unsupported media types.

## Test

### Plan a change review

When changing duplicate detection, check what a caller can see as well as what PostgreSQL stores. These cases cover reuse, privacy, expired links and simultaneous requests.

Start with [ShortLinkIntegrationTest](../src/test/java/com/example/shortener/link/ShortLinkIntegrationTest.java) and [LinkStorageIntegrationTest](../src/test/java/com/example/shortener/link/LinkStorageIntegrationTest.java).

| Check | Given | When | Expected result |
| --- | --- | --- | --- |
| Q01.01 Reuse | A user has an active link | Submit the same target from the same account | HTTP 409 with `DUPLICATE_URL` and the existing short URL. |
| Q09.03 Isolation | Only another account has a matching link | Submit its target as a second user | HTTP 201 with a distinct code. A repeat reveals only the second user’s code. |
| Q01.03 Expiry and deletion | The user's previous link expired or was deleted | Submit the original target again | HTTP 201 for a new link. |
| Q10.02 Concurrency | A new target and eight simultaneous requests from one account | Release all eight requests together | One 201, seven 409s, the same short URL in all responses and one database row. |

Run `./mvnw -Dtest=ShortLinkIntegrationTest,LinkStorageIntegrationTest test` with Docker running. Record the observed responses and stored state. The concurrency case checks correctness under contention. A throughput claim under Q11 requires a separate measurement.

### Check dependencies offline

Use Python 3 and [OSV-Scanner v2](https://google.github.io/osv-scanner/installation/)
on the review host. Maven downloads its normal build dependencies during
preparation. The advisory check runs locally using the public Maven database.

```sh
./mvnw -C clean verify dependency:tree
export OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY="$PWD/target/osv"
database="$OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY/osv-scalibr/Maven"
mkdir -p "$database"
curl -fsSL https://storage.googleapis.com/osv-vulnerabilities/Maven/all.zip -o "$database/all.zip" &&
  python3 check-dependencies.py
```

[The check](../check-dependencies.py) inventories application and test dependencies,
the plugins used by this build and their dependencies. It compares packaged
library names and versions with that inventory. Update `BUILD_PLUGINS` when
the lifecycle changes. A nonzero exit requires investigation. A missing database,
incomplete build or failed download leaves the check unverified. Record the
database date, scanner version and findings for every release.

Check the JDK, Maven distribution and images separately. For a Maven upgrade,
verify the ZIP against the Apache release checksum, then update both the URL
and `distributionSha256Sum` in [the wrapper settings](../.mvn/wrapper/maven-wrapper.properties).
The wrapper checks fresh downloads. Test with an empty `MAVEN_USER_HOME`.

The build maintainer reviews the multi-platform digest in [compose.yaml](../compose.yaml)
against `docker buildx imagetools inspect dhi.io/postgres:17-alpine3.23`.
Scan the pinned image on both supported platforms and record the results.

```sh
image=$(docker compose config --images db)
docker scout cves --platform linux/amd64 "registry://$image"
docker scout cves --platform linux/arm64 "registry://$image"
```

Review affected packages and available updates. Test the upgrade and rollback
with disposable data before changing an existing installation.

### Review web security

Use the [OWASP Top 10:2025](https://top10.owasp.org/2025/) risk IDs to organize the security review.
Start with the [browser test command](#browser-test) and Docker running.
It runs the full verification suite with disposable PostgreSQL databases,
a local identity provider and a temporary browser profile. Check that
`BrowserIntegrationTest` and `ownerDashboardInTheBrowser` actually ran.
Record the environment and results for each relevant control.

| Risk | Where to start | What to verify |
| --- | --- | --- |
| A01 Access control | `ShortLinkIntegrationTest`, `OwnerDashboardIntegrationTest` and `DatabaseRoleIntegrationTest` | An admin cannot manage another account’s links. Revoking the admin role takes effect in the same session. The runtime database account has limited grants. |
| A02 Configuration | `RequestSecurityIntegrationTest` and `ObservabilityIntegrationTest` | Check browser headers and which listener serves health and metrics. Compare with the deployed proxy and network policy. |
| A03 Supply chain | [Offline dependency check](#check-dependencies-offline), Maven Wrapper and Docker | Check packaged libraries and build plugins. Record build tool checksums, image digests and the date and scope of advisory checks. |
| A04 Cryptography | `setup-local.sh`, `UserSession` and `RequestSecurityFilterTest` | Verify password generation and file permissions with synthetic secrets. Check secure cookies, transport at the actual TLS endpoint and the deployment's secret rotation procedure. |
| A05 Injection | `ShortLinkRepository` and `google-test.js` | Trace SQL parameter binding. Save a title with an apostrophe and markup. Verify the displayed text and the value reopened for editing. |
| A06 Design | `RequestSecurityFilterTest` and `LinkStorageIntegrationTest` | Rejected attempts leave the owner's quota intact. Concurrent submissions for one visible target create one link. Short codes are public references. |
| A07 Authentication | `GoogleLoginIntegrationTest` and `RequestSecurityIntegrationTest` | Verify stable subject mapping across email changes, rejected unverified email, callback replay, rotated cookies and logout. Check real provider settings separately. |
| A08 Integrity | `DatabaseRoleIntegrationTest.flywayRejectsChangesToAnAppliedMigration` and `browser-test.js` | A changed migration copy fails checksum validation. The original still validates. The browser rejects unexpected response origins and aliases. Verify release provenance separately. |
| A09 Logging and alerting | [Security alerts](#security-alerts), `SecurityAlertsTest` and `ShortLinkExceptionHandlerTest` | Correlate a synthetic failure without exposing credentials or targets. Verify delivery and recovery at the configured destination. |
| A10 Exceptional conditions | `OwnerDashboardIntegrationTest.failedRoleLookupHidesTheDashboardAndRequiresAFreshPermissionCheck` | A failed role lookup returns 503 with an empty, non-cacheable response. The next request checks current permissions again. |

For a deployment review, record the release identifier, enabled profile,
ingress rules, identity provider, storage protection and monitoring evidence.
Use synthetic events and an approved test destination for alert checks.
Keep real keys, cookies, login codes and private links out of reports.
Local tests alone leave external controls unverified.

### Run the tests

Run `./mvnw clean verify` with Docker running. The integration tests use disposable PostgreSQL databases and separate roles. [IntegrationTestSupport](../src/test/java/com/example/shortener/IntegrationTestSupport.java) provides a synthetic secret for the local OpenID Connect client. [TestApiClient](../src/test/java/com/example/shortener/link/TestApiClient.java) sends requests without following redirects. [TestLinks](../src/test/java/com/example/shortener/TestLinks.java) prepares expired, renewed and deleted links directly in PostgreSQL. The tests verify permissions, expiry, renewal, deletion, reserved codes and decoding a generated QR image back to the exact short URL. They leave the local database untouched.

Run `./mvnw -Dtest=DatabaseRoleIntegrationTest test` to check a fresh database, repeated setup, upgrades from V1 and V9, and incorrect grants. [TestDatabase](../src/test/java/com/example/shortener/database/TestDatabase.java) supplies the shared PostgreSQL test configuration.

[TestPostgres](../src/test/java/com/example/shortener/database/TestPostgres.java) starts a local container with a random loopback port and a temporary database password. The tests need the Docker CLI on the host. The container receives no Docker socket and mounts no host data. Closing the test process input stops PostgreSQL and Docker removes the container. If startup fails, check `docker info` and pull the pinned image with `docker compose pull db`.

Run `./mvnw -Dtest=AdminRepositoryIntegrationTest test` to check the dashboard counts against PostgreSQL. [AdminRepositoryIntegrationTest](../src/test/java/com/example/shortener/admin/AdminRepositoryIntegrationTest.java) covers empty results, expiry, deletion and renewal. The exact deadline test uses a temporary view so the deadline and the count share the same database timestamp.

[LinkValidationIntegrationTest](../src/test/java/com/example/shortener/link/LinkValidationIntegrationTest.java) sends JSON with a fixed length and with chunked transfer encoding. In each case, 16,384 bytes create one row and 16,385 bytes return `413` without inserting a row. [RequestSecurityIntegrationTest](../src/test/java/com/example/shortener/link/RequestSecurityIntegrationTest.java) covers credentials, response headers and rate limits.

In tests that extend [LinkApiTestSupport](../src/test/java/com/example/shortener/link/LinkApiTestSupport.java), mark tests that send POST requests with `@DirtiesContext`. This discards the filter's quota after the test, including tokens consumed by rejected requests. The test suite keeps the real limits enabled.

### Review readability and shared definitions

Read each changed call and test in context. Can someone new to the project tell what the operation does, which units it expects and what happens on failure? Give opaque values a name and keep the expected behavior visible in tests.

Run `./mvnw -Dtest=ArchitectureTest,SharedDefinitionsTest,HumanReadabilityTest test` for a quick check without Docker. [SharedDefinitionsTest](../src/test/java/com/example/shortener/SharedDefinitionsTest.java) uses the JDK parser to find copied Java string literals. Application routes belong in `ApiRoutes`, shared metric names in `MetricNames` and the test Google client secret setting in `IntegrationTestSupport`. A failure identifies the source line and the class to reuse. Tests can still assert public routes and metric names independently. [HumanReadabilityTest](../src/test/java/com/example/shortener/HumanReadabilityTest.java) uses the same parser to report nested ternary expressions and adjacent boolean literals in method or constructor calls. For example, name both decisions in `update(true, false)` so that a reader can distinguish them at the call site. The same checks run in `./mvnw verify`.

Use the nesting and length warnings as review prompts. Check whether a new reader can predict the result from a call, follow one failure and find the test that would catch a broken rule. A long list of independent error mappings and deeply nested decisions have different costs for the reader.

### Review the concurrency and architecture checks

From the project root, run these checks with a full JDK 25. Neither command needs Docker or a browser.

```sh
./mvnw -Dtest=ShortLinkServiceTest,RedirectLookupsTest,LinkLifetimeTest,TokenBucketTest,ArchitectureTest test
./mvnw -Dtest=MutationChecks test
```

The first group also runs in the regular build. The second command runs the affected test classes on the original sources, then introduces one fault per isolated copy. Each fault must trigger the expected assertion. A surviving change, a compile error, a timeout or a missing source match fails the check. The cases cover lookup removal, collision retries, URL and host limits, IPv4 overflow, IPv6 zones, token refill, duration overflow, clock units, nested ternaries, adjacent boolean flags, package boundaries and shared definitions.

Three cases deliberately copy a redirect path, a metric name or a test client secret setting. Each failure must identify the responsible class and the edited file and line. The test client secret uses a synthetic marker. The check fails if this marker reaches the child build log or the test class's XML report.

| Check | What to look for |
| --- | --- |
| [Link lifetime](../src/test/java/com/example/shortener/link/LinkLifetimeTest.java) | Minutes, hours and days have the same upper bound. An explicit `never` removes the deadline. An empty expiry update is invalid. |
| [Three concurrent readers](../src/test/java/com/example/shortener/link/RedirectLookupsTest.java) | A reads a miss before an insert. B starts a new lookup after the insert. A finishes while B is still reading. C must share B's result. Both later readers must receive the target with exactly two repository calls in total. |
| [Token budget](../src/test/java/com/example/shortener/security/TokenBucketTest.java) | With the clock frozen, 32 callers start at a barrier. Exactly ten succeed. Both concurrency scenarios run on platform and virtual threads. |
| [Architecture](../src/test/java/com/example/shortener/ArchitectureTest.java) | The JDK's `jdeps` checks compiled application classes for package cycles, direct repository access outside the service, JDBC outside the repositories and HTTP dependencies in link logic. Link value objects may directly reference only the JDK and application classes. |

The reader test uses latches to control when each lookup returns and observes the waiting reader in `CompletableFuture.join()`. A different coordination primitive would require updating that observation. The [mutation checks](../src/test/java/com/example/shortener/MutationChecks.java) likewise require an exact match for each edited expression.

### Browser test

The browser suite targets current Chrome or Chromium and was verified in Chrome 159. Set `SHORTENER_BROWSER` to the browser executable. On macOS with Google Chrome installed, run

```sh
SHORTENER_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ./mvnw clean verify
```

Chrome runs headlessly in a temporary profile. The admin test delays a creation response until the user opens a new draft. The previous response must leave that draft untouched. The regular user test checks the mobile sign-in dialog, Google redirect, creation, duplicate response, sign-out and malformed API responses. The dashboard test also checks draft recovery and switches between logins with the same role. An HTTP client checks the public redirect without visiting the destination.

The Google tests use a loopback OpenID Connect provider with disposable signing keys. [GoogleLoginIntegrationTest](../src/test/java/com/example/shortener/link/GoogleLoginIntegrationTest.java) checks callbacks, rejected identities and session revocation. Each sign-in attempt gets a single-use code bound to its own account and nonce. [OwnerLinkIntegrationTest](../src/test/java/com/example/shortener/link/OwnerLinkIntegrationTest.java) covers private links and [OwnerDashboardIntegrationTest](../src/test/java/com/example/shortener/link/OwnerDashboardIntegrationTest.java) checks roles, the browser workflow and sign-out. Test scripts stay out of the application JAR. A live Google sign-in still requires the registered client and user consent.
