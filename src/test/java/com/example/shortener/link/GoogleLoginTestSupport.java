package com.example.shortener.link;

import java.net.URI;
import java.net.http.HttpResponse;
import java.util.UUID;

import org.junit.jupiter.api.AutoClose;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import org.springframework.test.annotation.DirtiesContext;

import com.example.shortener.IntegrationTestSupport;
import com.example.shortener.TestLinks;

import static com.example.shortener.link.TestGoogleProvider.OWNER;
import static org.assertj.core.api.Assertions.assertThat;

// Run the actual Spring authorization-code flow against a local test issuer.
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
		"app.google.client-id=test-client",
		"app.public-base-url=http://localhost:8080"})
@Import(TestGoogleProvider.class)
// Each suite gets its own owner database, quotas and local issuer.
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
abstract class GoogleLoginTestSupport extends IntegrationTestSupport {
	@AutoClose TestApiClient api;
	@Autowired private TestGoogleProvider provider;
	@Autowired private TestLinks accounts;

	UUID signedInOwnerId() {
		return accounts.ownerId(OWNER.subject());
	}

	String signInOtherUser() throws Exception {
		return ownerCookie(login(TestGoogleProvider.OTHER_USER));
	}

	String sessionCookieName() {
		return "ShortlinkLocal";
	}

	@BeforeEach
	void connectToApplication(@LocalServerPort int port) {
		api = new TestApiClient("localhost", port);
	}

	String signInOwner() throws Exception {
		return ownerCookie(login(OWNER));
	}

	HttpResponse<String> login(TestGoogleProvider.Account account) throws Exception {
		var attempt = beginLogin(account);
		return api.get(attempt.callback(), attempt.cookie());
	}

	record Attempt(String cookie, String callback) {}

	Attempt beginLogin(TestGoogleProvider.Account account) throws Exception {
		var start = api.get("/oauth2/authorization/google", "");
		assertThat(start.statusCode()).isEqualTo(302);
		var url = URI.create(start.headers().firstValue("Location").orElseThrow());
		var params = TestGoogleProvider.query(url.getRawQuery());
		assertThat(params.get("scope").split(" ")).containsExactlyInAnyOrder("openid", "email");
		assertThat(params).containsKeys("state", "nonce", "code_challenge");
		assertThat(params.get("code_challenge_method")).isEqualTo("S256");
		String header = start.headers().firstValue("Set-Cookie").orElseThrow();
		assertThat(header).startsWith(sessionCookieName() + "Login-")
				.contains("Max-Age=300", "SameSite=Lax", "HttpOnly", "; Secure", "Path=/login/oauth2/code/google")
				.doesNotContain("Domain=");
		String cookie = header.split(";")[0];
		String code = provider.authorize(account, params.get("nonce"));
		String callback = "/login/oauth2/code/google?code=" + code + "&state=" + params.get("state");
		return new Attempt(cookie, callback);
	}

	String ownerCookie(HttpResponse<String> response) {
		assertThat(response.headers().firstValue("Location").orElseThrow()).endsWith("login=success");
		var sessions = response.headers().allValues("Set-Cookie").stream()
				.filter(raw -> raw.startsWith(sessionCookieName() + "=")).toList();
		assertThat(sessions.size()).as("one application cookie after successful sign-in").isOne();
		String header = sessions.getFirst();
		assertThat(header).contains("Max-Age=900", "SameSite=Strict", "HttpOnly", "; Secure", "Path=/api/")
				.doesNotContain("Domain=");
		return header.split(";")[0];
	}
}
