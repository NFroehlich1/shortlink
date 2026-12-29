package com.example.shortener.link;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.simple.JdbcClient;

import com.example.shortener.IntegrationTestSupport;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class RedirectOnlyIntegrationTest extends IntegrationTestSupport {
	@Test
	void withoutGoogleOnlyPublicRedirectsRemainAvailable(@LocalServerPort int port, @Autowired JdbcClient jdbc)
			throws Exception {
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url)
				SELECT id, 'Public', 'https://example.org/old' FROM users WHERE google_sub IS NULL
				""").update();
		try (var api = new TestApiClient(port)) {
			assertThat(api.get("/api/session", "").body()).isEqualTo("{\"remainingSeconds\":0}");
			assertThat(api.get("/oauth2/authorization/google").statusCode()).isEqualTo(403);
			assertThat(api.get("/api/links", "").statusCode()).isEqualTo(401);
			assertThat(api.createLink("{\"targetUrl\":\"https://example.org/new\"}").statusCode()).isEqualTo(401);
			assertThat(api.get("/api/admin/overview", "").statusCode()).isEqualTo(401);
			assertThat(api.get("/r/Public").headers().firstValue("Location")).contains("https://example.org/old");
		}
	}
}
