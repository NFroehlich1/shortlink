# Shortlink

A self-hosted URL shortener with Google sign-in, private link libraries and a separate admin dashboard. Give a course page a memorable address like `/r/java`, print a QR code for it, and extend the link’s lifetime later without reprinting the code.

**Java 25** · **Spring Boot 4.2** · **PostgreSQL 17** · **Vanilla JavaScript**

[Quick start](#quick-start) · [Roles and permissions](#roles-and-permissions) · [API example](#try-the-api) · [Design decisions](#design-decisions) · [Tests](#tests) · [Developer guide](docs/development.md)

![Shortlink in dark mode showing the new short URL localhost:8080/r/java, with QR code and copy actions](docs/images/shorten.png)

## Quick start

You need JDK 25, Docker with Compose, a POSIX shell, Python 3, OpenSSL, unzip and a [Google OAuth web client](docs/development.md#google-sign-in). For the test suite, Docker and JDK 25 are enough to run without Google credentials. The repository includes the Maven Wrapper. Spring Boot serves the HTML, CSS and JavaScript directly.

For an existing database, read [the PostgreSQL upgrade steps](docs/development.md#update-the-database-container) before running setup. The old volume needs a one-time backup and restore.

Start Docker and check that ports `5432` (PostgreSQL), `8080` (app) and `8081` (local metrics) are free. Register `http://localhost:8080/login/oauth2/code/google` as the redirect URI. Keep the downloaded client JSON outside the repository.

From the directory containing `pom.xml`, run

```sh
./setup-local.sh
python3 setup-google.py /path/to/client.json
SPRING_PROFILES_ACTIVE=local ./mvnw spring-boot:run
```

Import the client once. Later starts reuse the credentials in `.secrets/` and the PostgreSQL volume. Keep both private. Without a client, existing redirects work and link creation stays disabled.

1. Open [localhost:8080](http://localhost:8080) and choose **Sign in → Continue with Google**.
2. Choose **New link**, paste `https://example.org/java` and enter `java` under **Alias**. Leave it blank for a random eight-character code.
3. Select **Shorten link**. Submit the same destination again to see your existing short URL.
4. In a separate browser profile, sign in with another account. Its library starts empty. The same destination can have a different short URL there.

Stop Spring Boot with Ctrl+C and PostgreSQL with `docker compose stop db`. For an existing installation read [upgrading from a single owner](docs/development.md#upgrading-from-a-single-owner) before restarting.

## Roles and permissions

Guests can open active short links and see their destinations. Signing in with Google gives each user a private link library. Every new account starts as `USER`.

| Action | Guest | `USER` | `ADMIN` |
| --- | :---: | :---: | :---: |
| Open an active short link | Yes | Yes | Yes |
| Create a short link or choose a custom alias | No | Yes | Yes |
| View your own link library | No | Yes | Yes |
| Edit private titles, change expiry or delete your own links | No | Yes | Yes |
| Download QR codes for your own active links | No | Yes | Yes |
| View another user’s library or manage their links | No | No | No |
| View the system dashboard and aggregate metrics | No | No | Yes |

A database operator [grants or revokes admin access](docs/development.md#admin-dashboard). The API checks the current role on every dashboard request.

## Try the API

While signed in on the app’s own page, run this in the browser console. The browser sends the session cookie automatically.

```js
const response = await fetch('/api/links', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    targetUrl: 'https://example.org/courses/spring/notes',
    customCode: 'spring_notes',
    validFor: '7d'
  })
})
console.log(response.status, await response.json())
```

| Action | Expected response on a fresh database |
| --- | --- |
| Submit once | `201 Created` with `Location: http://localhost:8080/r/spring_notes` |
| Submit again from the same account | `409 Conflict` with `DUPLICATE_URL` and the same short URL |
| Submit without signing in | `401 Unauthorized` with `SIGN_IN_REQUIRED` |
| Run `curl -i http://localhost:8080/r/spring_notes` | `302 Found` with the original destination in `Location` |

The [API guide](docs/development.md#check-the-api) covers input limits, permissions, rate limits and [error responses](docs/development.md#api-errors).

## Manage links

Open [**My links**](docs/development.md#filter-links-by-expiry) and select **Expiring soon** to see which links expire in the next seven days. Use **Expired** to find links to renew. You can also edit a private title or download a QR code for an active link. Deleting a link permanently reserves its alias so an old QR code cannot point to a new destination.

<details>
<summary>View a personal link library</summary>

![My links in light mode with four expiry filters, two active links and an expired link with a Renew action](docs/images/library.png)

</details>

<details>
<summary>View the admin dashboard</summary>

The [admin dashboard](docs/development.md#admin-dashboard) shows request traffic, redirects, errors, JVM memory and database pool usage.

![System overview for a local test run showing traffic, response counts by endpoint and runtime metrics](docs/images/dashboard.png)

</details>

## Design decisions

What happens if eight requests from the same account try to shorten the same URL at once? The [concurrency test](src/test/java/com/example/shortener/link/LinkStorageIntegrationTest.java) expects one new row, one `201` and seven `409` responses, all pointing to the same short URL.

- **Concurrent writes.** [ShortLinkRepository](src/main/java/com/example/shortener/link/ShortLinkRepository.java) takes a PostgreSQL transaction lock for the owner and destination before checking for a duplicate. The primary key independently prevents two destinations from claiming the same alias.
- **Private history.** [Google’s stable account identifier](https://developers.google.com/identity/openid-connect/openid-connect) maps each sign-in to a local user ID. Duplicate checks and private titles are scoped to that ID. [The access tests](src/test/java/com/example/shortener/link/ShortLinkIntegrationTest.java) check that a duplicate response cannot disclose another user’s link.
- **Concurrent redirects.** [RedirectLookups](src/main/java/com/example/shortener/link/RedirectLookups.java) lets overlapping requests for the same code share a database lookup. It discards the result when the lookup finishes so later requests see expiry and deletion.

Follow a request from [controller](src/main/java/com/example/shortener/link/ShortLinkController.java) to [service](src/main/java/com/example/shortener/link/ShortLinkService.java) to [repository](src/main/java/com/example/shortener/link/ShortLinkRepository.java), or start with the [browser entry point](src/main/resources/static/app.js). [Flyway migrations](src/main/resources/db/migration) define the schema and database permissions.

## Tests

With Docker running, execute `./mvnw clean verify`. Integration tests use the local Docker CLI to start disposable databases from the same pinned PostgreSQL image as Compose. Google sign-in tests use a local identity provider.

To include the two browser tests, set `SHORTENER_BROWSER` to a Chrome or Chromium executable. For example, on macOS run

```sh
SHORTENER_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ./mvnw clean verify
```

See the [test guide](docs/development.md#test) for focused test runs, architecture checks and mutation tests.

## Before sharing links publicly

A `localhost` URL only works on the device running Shortlink. Set `PUBLIC_BASE_URL` to a reachable HTTPS origin before printing QR codes. The local setup uses in-memory sessions and per-account rate limits on each instance. Keep the management listener private.

Review [database roles](docs/development.md#how-database-access-is-checked), [security alerts](docs/development.md#security-alerts) and the [offline dependency check](docs/development.md#check-dependencies-offline) before deployment.
