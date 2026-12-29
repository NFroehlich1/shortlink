package com.example.shortener.link;

import java.net.URI;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.jdbc.core.simple.JdbcClient;

import com.example.shortener.database.TestPostgres;

import static com.example.shortener.link.TestGoogleProvider.OWNER;
import static org.assertj.core.api.Assertions.assertThat;

class GoogleLoginIntegrationTest extends GoogleLoginTestSupport {
	@Autowired MeterRegistry meters;

	@Test
	void requiresVerifiedEmailAndUsesTheSubjectAcrossEmailChanges() throws Exception {
		double failuresBefore = failedLogins();
		assertThat(api.get("/api/session", "").body()).contains("\"google\":true");
		assertThat(api.get("/api/links", "").statusCode()).isEqualTo(401);
		var unverified = new TestGoogleProvider.Account(OWNER.subject(), OWNER.email(), false);
		var denied = login(unverified);
		assertThat(denied.headers().firstValue("Location").orElseThrow()).endsWith("login=denied");
		assertThat(denied.headers().allValues("Set-Cookie")).noneMatch(value -> value.startsWith("ShortlinkLocal="));

		String cookie = signInOwner();
		assertThat(api.get("/api/session", cookie).body()).contains("\"signedIn\":true")
				.doesNotContain(OWNER.email(), OWNER.subject(), "local-test");
		assertThat(api.get("/api/links", cookie).statusCode()).isEqualTo(200);
		var created = api.writeJson("/api/links", "POST", cookie, "{\"targetUrl\":\"https://example.org/signed-in\"}");
		assertThat(created.statusCode()).isEqualTo(201);
		var page = api.get("/api/links", cookie);
		assertThat(page.body()).contains("https://example.org/signed-in").doesNotContain("google_sub", "owner_id");
		assertThat(page.headers().firstValue("Cache-Control")).contains("no-store");
		assertThat(api.get("/api/links?before=invalid!", cookie).statusCode()).isEqualTo(404);
		var foreign = api.browserRequest("/api/links", cookie).setHeader("Sec-Fetch-Site", "same-site").build();
		assertThat(api.send(foreign).statusCode()).isEqualTo(401);
		var changedEmail = new TestGoogleProvider.Account(OWNER.subject(), "changed@example.org", true);
		String returning = ownerCookie(login(changedEmail));
		assertThat(api.get("/api/links", returning).body()).contains("https://example.org/signed-in");
		var changedSubject = new TestGoogleProvider.Account("distinct-subject", OWNER.email(), true);
		String separate = ownerCookie(login(changedSubject));
		assertThat(api.get("/api/links", separate).body()).doesNotContain("https://example.org/signed-in");
		assertThat(api.get("/api/session", separate).body()).contains("\"role\":\"USER\"");
		assertThat(failedLogins() - failuresBefore).isEqualTo(1);
		assertThat(api.send(api.browserRequest("/api/session", cookie).DELETE().build()).statusCode())
				.isEqualTo(204);
		assertThat(api.get("/api/links", cookie).statusCode()).isEqualTo(401);
	}

	@Test
	@ExtendWith(OutputCaptureExtension.class)
	void rejectsWrongStateMissingCookieAndReplayedCallbacks(CapturedOutput output) throws Exception {
		double failuresBefore = failedLogins();
		var attempt = beginLogin(OWNER);
		String callback = attempt.callback();
		String cookie = attempt.cookie();
		assertThat(api.get(callback + "wrong", cookie).headers().firstValue("Location").orElseThrow()).endsWith("login=expired");
		assertThat(api.get(callback, "").headers().firstValue("Location").orElseThrow()).endsWith("login=browser");
		ownerCookie(api.get(callback, cookie));
		assertThat(api.get(callback, cookie).headers().firstValue("Location").orElseThrow()).endsWith("login=expired");

		assertThat(failedLogins() - failuresBefore).isEqualTo(3);
		assertLoginDiagnostics(output.getAll(), attempt);
	}

	@Test
	void cancellingGoogleConsentDoesNotCountAsFailedAuthentication() throws Exception {
		double failuresBefore = failedLogins();
		var attempt = beginLogin(OWNER);
		var callback = URI.create(attempt.callback());
		var state = TestGoogleProvider.query(callback.getRawQuery()).get("state");
		var cancelled = api.get(callback.getPath() + "?error=access_denied&state=" + state, attempt.cookie());
		assertThat(cancelled.headers().firstValue("Location")).contains("/?login=cancelled");
		assertThat(failedLogins()).isEqualTo(failuresBefore);
	}

	private double failedLogins() {
		return meters.get("shortlink.login.failures").counter().count();
	}

	private static void assertLoginDiagnostics(String logs, Attempt attempt) {
		var parameters = TestGoogleProvider.query(URI.create(attempt.callback()).getRawQuery());
		String cookieValue = attempt.cookie().split("=", 2)[1];
		var privateValues = List.of(parameters.get("code"), parameters.get("state"), cookieValue, OWNER.subject(), OWNER.email());
		// A failure must not echo the captured log or the matching credential.
		boolean exposed = privateValues.stream().anyMatch(logs::contains);
		assertThat(exposed).as("Login logs contain private data").isFalse();
		assertThat(logs).contains("Google login failed stage=expired", "Google login failed stage=cookie_missing");
	}

	@Test
	void aNewAccountCannotInheritUnclaimedLegacyLinks(@Autowired JdbcClient jdbc) throws Exception {
		assertThat(jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url)
				SELECT id, 'Legacy', 'https://example.org/unclaimed' FROM users WHERE google_sub IS NULL
				""").update()).isOne();

		var firstLogin = new TestGoogleProvider.Account("new-subject", "new@example.org", true);
		String session = ownerCookie(login(firstLogin));
		assertThat(api.get("/api/links", session).body()).doesNotContain("Legacy", "unclaimed");
		assertThat(api.writeJson("/api/links/Legacy", "DELETE", session, "").statusCode()).isEqualTo(404);
		assertThat(api.get("/r/Legacy").headers().firstValue("Location")).contains("https://example.org/unclaimed");
	}

	@Test
	void concurrentFirstLoginsShareOnePrivateLibrary(@Autowired JdbcClient jdbc) throws Exception {
		var account = new TestGoogleProvider.Account("simultaneous", "simultaneous@example.org", true);
		var first = beginLogin(account);
		var second = beginLogin(account);
		var start = new CyclicBarrier(2);
		try (var browsers = Executors.newVirtualThreadPerTaskExecutor()) {
			var firstSession = browsers.submit(() -> completeTogether(first, start));
			var secondSession = browsers.submit(() -> completeTogether(second, start));
			String creator = firstSession.get(15, TimeUnit.SECONDS);
			String reader = secondSession.get(15, TimeUnit.SECONDS);
			assertThat(creator).isNotEqualTo(reader);
			String body = "{\"targetUrl\":\"https://example.org/concurrent-sign-in\"}";
			assertThat(api.writeJson("/api/links", "POST", creator, body).statusCode()).isEqualTo(201);
			assertThat(api.get("/api/links", reader).body()).contains("concurrent-sign-in");
		}
		assertThat(jdbc.sql("SELECT role FROM users WHERE google_sub = ?")
				.param(account.subject()).query(String.class).list()).containsExactly("USER");
	}

	private String completeTogether(Attempt attempt, CyclicBarrier start) throws Exception {
		start.await(10, TimeUnit.SECONDS);
		return ownerCookie(api.get(attempt.callback(), attempt.cookie()));
	}

	@Test
	@ExtendWith(OutputCaptureExtension.class)
	void failedAccountStorageCreatesNoSessionAndAllowsRetry(@Autowired TestPostgres database,
			CapturedOutput output) throws Exception {
		var account = new TestGoogleProvider.Account("blocked-subject", "hidden@example.org", true);
		try (var db = database.connectAsAdmin(); var sql = db.createStatement()) {
			sql.execute("ALTER TABLE users ADD CONSTRAINT simulate_failure CHECK (google_sub <> 'blocked-subject')");
			try {
				var failed = login(account);
				assertThat(failed.headers().firstValue("Location")).contains("/?login=failed");
				assertThat(failed.headers().allValues("Set-Cookie")).noneMatch(value -> value.startsWith("ShortlinkLocal="));
				assertThat(output.getAll()).contains("stage=account_storage").doesNotContain(account.subject(), account.email());
			} finally {
				sql.execute("ALTER TABLE users DROP CONSTRAINT simulate_failure");
			}
		}
		String session = ownerCookie(login(account));
		assertThat(api.get("/api/session", session).body()).contains("\"role\":\"USER\"");
	}

	@Test
	void independentBrowserLoginsStayBoundToTheirOwnCookies() throws Exception {
		var chrome = beginLogin(OWNER);
		var safari = beginLogin(OWNER);
		var wrongBrowser = api.get(safari.callback(), chrome.cookie());
		assertThat(wrongBrowser.headers().firstValue("Location").orElseThrow()).endsWith("login=browser");
		String first = ownerCookie(api.get(chrome.callback(), chrome.cookie()));
		String second = ownerCookie(api.get(safari.callback(), safari.cookie()));
		assertThat(first).isNotEqualTo(second);
		assertThat(api.get("/api/links", first).statusCode()).isEqualTo(200);
		assertThat(api.get("/api/links", second).statusCode()).isEqualTo(200);
		var logout = api.send(api.browserRequest("/api/session", first).DELETE().build());
		assertThat(logout.headers().firstValue("Set-Cookie").orElseThrow())
				.startsWith("ShortlinkLocal=").contains("Max-Age=0", "; Secure", "HttpOnly", "SameSite=Strict");
		assertThat(api.get("/api/links", first).statusCode()).isEqualTo(401);
		assertThat(api.get("/api/links", second).statusCode()).isEqualTo(200);
	}

	@Test
	void pendingSignInsInTwoTabsDoNotReplaceEachOther() throws Exception {
		var first = beginLogin(OWNER);
		var second = beginLogin(OWNER);
		assertThat(first.cookie().split("=")[0]).isNotEqualTo(second.cookie().split("=")[0]);
		String cookies = first.cookie() + "; " + second.cookie();
		assertThat(api.get(second.callback(), first.cookie()).headers().firstValue("Location").orElseThrow()).endsWith("login=browser");
		assertThat(api.get(second.callback(), cookies).headers().firstValue("Location").orElseThrow()).endsWith("login=success");
		assertThat(api.get(first.callback(), first.cookie()).headers().firstValue("Location").orElseThrow()).endsWith("login=success");
		assertThat(api.get(first.callback(), cookies).headers().firstValue("Location").orElseThrow()).endsWith("login=expired");
	}
}
