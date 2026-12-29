package com.example.shortener.link;

import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;

import jakarta.servlet.ServletContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.annotation.DirtiesContext;

import static org.assertj.core.api.Assertions.assertThat;

class RequestSecurityIntegrationTest extends LinkApiTestSupport {
	private static final String LEGACY_BEARER = "Bearer " + "ab".repeat(32);

	@Test
	@DirtiesContext
	void legacyBearerCannotCreateLinksOrEstablishASession() throws Exception {
		for (String path : List.of("/api/links", "/api/links/code-check", "/api/links/title-check")) {
			var request = api.browserRequest(path, "").header("Authorization", LEGACY_BEARER)
					.POST(HttpRequest.BodyPublishers.ofString("{}")).build();
			assertThat(api.send(request).statusCode()).isEqualTo(401);
		}
		var removed = api.browserRequest("/api/session", "").header("Authorization", LEGACY_BEARER)
				.POST(HttpRequest.BodyPublishers.noBody()).build();
		var response = api.send(removed);
		assertThat(response.statusCode()).isEqualTo(405);
		assertThat(response.headers().firstValue("Set-Cookie")).isEmpty();
	}

	@Test
	void aDifferentSiteCannotCreateLinksOrEndTheSession() throws Exception {
		var logout = api.browserRequest("/api/session", cookie).setHeader("Sec-Fetch-Site", "same-site").DELETE();
		assertThat(api.send(logout.build()).statusCode()).isEqualTo(403);
		var foreign = api.browserRequest("/api/links", cookie).setHeader("Sec-Fetch-Site", "cross-site")
				.POST(HttpRequest.BodyPublishers.ofString("{}"));
		assertThat(api.send(foreign.build()).statusCode()).isEqualTo(401);
		assertThat(api.get("/api/links", cookie).statusCode()).isEqualTo(200);
	}

	@Test
	void aDraftFromAnotherSessionCannotBeSubmittedAfterAnAccountSwitch() throws Exception {
		var previous = json.readTree(api.get("/api/session", cookie).body()).get("viewId").asString();
		String other = signInOtherUser();
		var request = api.browserRequest("/api/links", other).header("X-Session-View", previous)
				.header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofString("{\"targetUrl\":\"https://example.org/old-draft\"}"));
		assertThat(api.send(request.build()).statusCode()).isEqualTo(401);
		assertThat(api.get("/api/links", other).body()).doesNotContain("old-draft");
	}

	@Test
	void submittingAnOwnerOrRoleCannotChangeTheAuthenticatedAccount() throws Exception {
		String other = signInOtherUser();
		String body = """
				{"targetUrl":"https://example.org/scoped","ownerId":"%s","role":"ADMIN","customCode":"my_scope"}
				""".formatted(ownerId);
		var created = api.writeJson("/api/links", "POST", other, body);
		assertThat(created.statusCode()).isEqualTo(201);
		assertThat(api.get("/api/links", cookie).body()).doesNotContain("my_scope");
		assertThat(api.get("/api/links", other).body()).contains("my_scope");
		assertThat(api.get("/api/admin/overview", other).statusCode()).isEqualTo(403);
	}

	@Test
	void headersProtectThePageAndConfigOnlyExposesPublicLinkSettings() throws Exception {
		HttpResponse<String> page = api.get("/");
		assertThat(page.statusCode()).isEqualTo(200);
		assertThat(page.headers().firstValue("Content-Security-Policy").orElseThrow())
				.contains("default-src 'none'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'");
		assertThat(page.headers().firstValue("Referrer-Policy")).contains("no-referrer");
		assertThat(page.headers().firstValue("X-Content-Type-Options")).contains("nosniff");
		assertThat(page.headers().firstValue("X-Frame-Options")).contains("DENY");
		assertThat(page.headers().firstValue("Permissions-Policy").orElseThrow()).contains("camera=()");
		assertThat(json.readTree(api.get("/api/config").body()))
				.isEqualTo(json.readTree("""
						{"publicBaseUrl":"https://short.example/","linkPageSize":20,"expiringSoonDays":7}
						"""));
		assertThat(page.body()).contains("Continue with Google").doesNotContain("creation key");
	}

	@Test
	@DirtiesContext
	void linkCreationRequiresGoogleSignIn() throws Exception {
		var request = api.request("/api/links").header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofString("{\"targetUrl\":\"https://example.com/\"}")).build();
		var response = api.send(request);
		assertThat(assertProblem(response, 401).get("errorCode").asString()).isEqualTo("SIGN_IN_REQUIRED");
		assertThat(response.headers().firstValue("WWW-Authenticate")).isEmpty();
		assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
	}

	@Test
	@DirtiesContext
	void rateLimitHasItsOwnCodeAndRetryHeader() throws Exception {
		var request = api.request("/api/links").POST(HttpRequest.BodyPublishers.noBody()).build();
		for (int i = 0; i < TestApiClient.REJECTED_REQUEST_QUOTA; i++) {
			assertProblem(api.send(request), 401);
		}
		var limited = api.send(request);
		assertThat(assertProblem(limited, 429).get("errorCode").asString()).isEqualTo("RATE_LIMIT_EXCEEDED");
		assertThat(limited.headers().firstValue("Retry-After").orElseThrow()).matches("[1-6]");
	}

	@Test
	void doesNotInstallWebSocketSupport(@Autowired ServletContext context) {
		assertThat(context.getAttribute("jakarta.websocket.server.ServerContainer")).isNull();
		assertThat(context.getFilterRegistrations().values())
				.noneMatch(filter -> filter.getClassName().equals("org.apache.tomcat.websocket.server.WsFilter"));
	}
}
