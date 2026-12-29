package com.example.shortener.link;

import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import com.example.shortener.database.TestPostgres;
import com.example.shortener.security.OwnerRepository;
import com.example.shortener.security.OwnerRepository.Role;

import static com.example.shortener.link.TestGoogleProvider.OWNER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doThrow;

class OwnerDashboardIntegrationTest extends GoogleLoginTestSupport {
	@Autowired JdbcClient jdbc;
	@Autowired TestPostgres postgres;
	@Autowired ObjectMapper mapper;
	@MockitoSpyBean OwnerRepository owners;

	@Test
	void monitoringRequiresTheCurrentRoleAndAnOwnerSession() throws Exception {
		String url = "/api/admin/overview";
		assertThat(api.get(url, "").statusCode()).isEqualTo(401);
		String cookie = signInOwner();
		assertThat(api.get("/api/session", cookie).body()).contains("\"role\":\"USER\"");
		assertThat(api.get(url, cookie).statusCode()).isEqualTo(403);
		setOwnerRole(Role.ADMIN);
		try {
			assertThat(api.get("/api/session", cookie).body()).contains("\"role\":\"ADMIN\"");
			var noOrigin = api.browserRequest(url, cookie).setHeader("Sec-Fetch-Site", "cross-site").build();
			assertThat(api.send(noOrigin).statusCode()).isEqualTo(401);
			var body = "{\"targetUrl\":\"file:///private-input\"}";
			assertThat(api.writeJson("/api/links", "POST", cookie, body).statusCode()).isEqualTo(400);
			assertThat(api.get("/r/Fake0000", "").statusCode()).isEqualTo(404);
			var overview = api.get(url, cookie);
			assertThat(overview.statusCode()).isEqualTo(200);
			assertThat(overview.headers().firstValue("Cache-Control")).contains("no-store");
			assertDashboardFields(mapper.readTree(overview.body()));
			assertThat(overview.body()).contains("INVALID_SCHEME", "LINK_NOT_FOUND", "/r/{code}", "heapUsed", "traffic")
					.doesNotContain("private-input", "Fake0000", "/api/admin", OWNER.email(), OWNER.subject(), "targetUrl", "google_sub");
		} finally {
			setOwnerRole(Role.USER);
		}
		assertThat(api.get(url, cookie).statusCode()).isEqualTo(403);
	}

	@Test
	@DirtiesContext
	void adminAccessDoesNotGrantOwnershipOfAnotherUsersLinks() throws Exception {
		String admin = signInOwner();
		String user = signInOtherUser();
		setOwnerRole(Role.ADMIN);
		try {
			String path = "/api/links/separate_account";
			String link = """
					{"targetUrl":"https://example.org/shared","customCode":"separate_account","title":"Shared"}
					""";
			assertThat(api.writeJson("/api/links", "POST", user, link).statusCode()).isEqualTo(201);
			assertThat(api.get("/api/admin/overview", user).statusCode()).isEqualTo(403);
			assertThat(api.get("/api/admin/overview", admin).statusCode()).isEqualTo(200);
			assertThat(api.get("/api/links", admin).body()).doesNotContain("separate_account", "Shared");
			assertThat(api.get(path + "/qr.png", admin).statusCode()).isEqualTo(404);
			assertThat(api.writeJson(path + "/title", "PUT", admin, "{\"title\":\"New\"}").statusCode()).isEqualTo(404);
			assertThat(api.writeJson(path + "/expiry", "PUT", admin, "{\"validFor\":\"7d\"}").statusCode()).isEqualTo(404);
			assertThat(api.writeJson(path, "DELETE", admin, "").statusCode()).isEqualTo(404);
			var title = "{\"title\":\"Shared\"}";
			assertThat(api.writeJson("/api/links/title-check", "POST", admin, title).statusCode()).isEqualTo(204);
			assertThat(api.writeJson("/api/links/title-check", "POST", user, title).statusCode()).isEqualTo(409);
			var ownLink = link.replace("separate_account", "admin_copy");
			assertThat(api.writeJson("/api/links", "POST", admin, ownLink).statusCode()).isEqualTo(201);
			assertThat(api.get("/api/links", user).body()).contains("separate_account", "Shared").doesNotContain("admin_copy");
			assertThat(api.get("/r/separate_account").statusCode()).isEqualTo(302);
			assertThat(api.get("/api/session", signInOwner()).body()).contains("\"role\":\"ADMIN\"");
		} finally {
			setOwnerRole(Role.USER);
		}
	}

	@Test
	void failedRoleLookupHidesTheDashboardAndRequiresAFreshPermissionCheck() throws Exception {
		String cookie = signInOwner();
		String url = "/api/admin/overview";
		setOwnerRole(Role.ADMIN);
		try {
			assertThat(api.get(url, cookie).statusCode()).isEqualTo(200);
			// Simulate one unavailable role lookup without interrupting the database.
			doThrow(new DataAccessResourceFailureException("role lookup unavailable"))
					.doCallRealMethod().when(owners).role(signedInOwnerId());

			var unavailable = api.get(url, cookie);
			assertThat(unavailable.statusCode()).isEqualTo(503);
			assertThat(unavailable.headers().firstValue("Cache-Control")).contains("no-store");
			assertThat(unavailable.body()).isEmpty();
			assertThat(api.get(url, cookie).statusCode()).isEqualTo(200);
		} finally {
			setOwnerRole(Role.USER);
		}
		assertThat(api.get(url, cookie).statusCode()).isEqualTo(403);
	}

	@Test
	@EnabledIfEnvironmentVariable(named = "SHORTENER_BROWSER", matches = ".+")
	@DirtiesContext // The browser exercises nearly the entire account management quota.
	void ownerDashboardInTheBrowser(@TempDir Path dir) throws Exception {
		signInOwner();
		var owner = signedInOwnerId();
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, title)
				SELECT :owner, 'Test' || lpad(n::text, 4, '0'),
				       CASE WHEN n = 22 THEN 'https://1234567890123/legacy?private=value'
				            ELSE 'https://example.org/demo/' || n || '?private=value' END,
				       CASE WHEN n = 1 THEN 'Hidden sample' END
				FROM generate_series(1, 22) n
				""").param("owner", owner).update();
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at) VALUES
				    (:owner, 'renew_me', 'https://example.org/renew', now() - interval '1 hour'),
				    (:owner, 'old_copy', 'https://example.org/renew', now() - interval '2 hours')
				""").param("owner", owner).update();
		// The provider runs on 127.0.0.1, so the return to localhost is a cross-site navigation.
		setOwnerRole(Role.ADMIN);
		try {
			String dom = BrowserIntegrationTest.runChrome(api.url("/oauth2/authorization/google"), dir);
			String pageStatus = dom.substring(0, Math.min(390, dom.length()));
			assertThat(pageStatus).contains("data-passed=\"dashboard\"");
		} finally {
			setOwnerRole(Role.USER);
		}
	}

	private void setOwnerRole(Role role) throws Exception {
		try (var db = postgres.connectAsAdmin();
				var statement = db.prepareStatement("UPDATE users SET role = ? WHERE google_sub = ?")) {
			statement.setString(1, role.name());
			statement.setString(2, OWNER.subject());
			assertThat(statement.executeUpdate()).isOne();
		}
	}

	private static void assertDashboardFields(JsonNode overview) {
		assertThat(overview.propertyNames()).containsExactlyInAnyOrder(
				"timestamp", "links", "system", "latency", "endpoints", "issues", "traffic");
		assertThat(overview.get("links").propertyNames()).containsExactlyInAnyOrder("active", "expired", "deleted");
		assertThat(overview.get("system").propertyNames()).containsExactlyInAnyOrder("uptimeSeconds", "heapUsed",
				"heapMax", "cpu", "threads", "poolActive", "poolMax", "poolPending", "collisions", "sharedLookups");
		assertThat(overview.get("latency").propertyNames()).containsExactlyInAnyOrder("p50", "p95", "p99");
		assertThat(overview.get("endpoints").get(0).propertyNames()).containsExactlyInAnyOrder(
				"method", "path", "count", "success", "redirects", "clientErrors", "serverErrors", "meanMs");
		assertThat(overview.get("issues").get(0).propertyNames()).containsExactlyInAnyOrder("status", "code", "count");
		assertThat(overview.get("traffic").get(0).propertyNames()).containsExactlyInAnyOrder("time", "requests", "errors");
	}
}
