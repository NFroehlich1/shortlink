package com.example.shortener.link;

import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.annotation.DirtiesContext;

import com.example.shortener.TestLinks;

import static org.assertj.core.api.Assertions.assertThat;

class LinkValidationIntegrationTest extends LinkApiTestSupport {
	@Autowired TestLinks testLinks;
	@Autowired JdbcClient jdbc;

	private enum TransferMode { FIXED_LENGTH, CHUNKED }

	@ParameterizedTest
	@EnumSource(TransferMode.class)
	@DirtiesContext
	void enforcesBodyLimitWithAndWithoutContentLength(TransferMode mode) throws Exception {
		String accepted = "https://example.org/at-limit/" + mode;
		String rejected = "https://example.org/over-limit/" + mode;
		int limit = TestApiClient.MAX_BODY_BYTES;

		assertThat(sendSizedRequest(accepted, limit, mode).statusCode()).isEqualTo(201);
		assertThat(testLinks.countForTarget(accepted)).isOne();

		var problem = assertProblem(sendSizedRequest(rejected, limit + 1, mode), 413);
		assertThat(problem.has("errorCode")).isFalse();
		assertThat(testLinks.countForTarget(rejected)).isZero();
	}

	private HttpResponse<String> sendSizedRequest(String target, int bytes, TransferMode mode) throws Exception {
		String jsonBody = TestApiClient.linkRequestOfSize(target, bytes);
		byte[] body = jsonBody.getBytes(StandardCharsets.UTF_8);
		assertThat(body).hasSize(bytes);
		if (mode == TransferMode.FIXED_LENGTH) return api.createLink(jsonBody);

		var chunks = HttpRequest.BodyPublishers.ofByteArrays(List.of(body));
		assertThat(chunks.contentLength()).isNegative();
		return api.createLink(chunks);
	}

	@Test
	@DirtiesContext
	void frameworkErrorsKeepTheirHttpStatus() throws Exception {
		assertThat(api.get("/api/links").statusCode()).isEqualTo(401);
		var unsupported = api.browserRequest("/api/links", cookie).PUT(HttpRequest.BodyPublishers.noBody()).build();
		assertThat(assertProblem(api.send(unsupported), 405).has("errorCode")).isFalse();
		var request = api.browserRequest("/api/links", cookie).header("Content-Type", "text/plain")
				.POST(HttpRequest.BodyPublishers.ofString("not JSON")).build();
		assertThat(assertProblem(api.send(request), 415)
				.has("errorCode")).isFalse();
	}

	@Test
	@DirtiesContext
	void invalidAliasesReportTheProblemWithoutFallingBackToRandom() throws Exception {
		String target = "https://example.org/invalid-code";
		for (var entry : Map.of("course name", 7, "a/b", 2, "-bad", 1, "bad_", 4, "a#b", 2,
				"x".repeat(65), 65, "ñ", 1, "a\nb", 2, "", 0).entrySet()) {
			var request = new CreateShortLinkRequest(target, null, null, entry.getKey());
			var problem = assertProblem(api.createLink(json.writeValueAsString(request)), 400);
			assertThat(problem.get("errorCode").asString()).isEqualTo("INVALID_CODE");
			if (entry.getValue() > 0) assertThat(problem.get("position").asInt()).isEqualTo(entry.getValue());
		}
		assertThat(testLinks.countForTarget(target)).isZero();
	}

	@Test
	@DirtiesContext
	void onlyStoresTargetsThatFitTheRedirectHeader() throws Exception {
		String prefix = "https://example.com/";
		String boundary = prefix + "界".repeat(452) + "x".repeat(8);
		String encoded = URI.create(boundary).toASCIIString();
		assertThat(encoded).hasSize(4096);
		assertRedirectsToEncodedUrl(boundary, encoded);

		for (String target : List.of(boundary + "x", prefix + "界".repeat(1000), prefix + "ä".repeat(2028))) {
			String body = json.writeValueAsString(new CreateShortLinkRequest(target));
			var problem = assertProblem(api.createLink(body), 400);
			assertThat(problem.get("errorCode").asString()).isEqualTo("ENCODED_URL_TOO_LONG");
			assertThat(problem.get("code").asString()).isEqualTo("target_url_too_long");
			String encodedTarget = URI.create(target).toASCIIString();
			assertThat(problem.get("actualLength").asInt()).isEqualTo(encodedTarget.length());
			assertThat(problem.get("maxLength").asInt()).isEqualTo(4096);
			assertThat(problem.get("detail").asString()).contains("4,096 bytes");
			assertThat(problem.has("position")).isFalse();
			assertThat(testLinks.countForTarget(encodedTarget)).isZero();
		}
	}

	@Test
	@DirtiesContext
	void rejectsBadAuthoritiesBeforeStoringAnything() throws Exception {
		String label = "a".repeat(63);
		String host = (label + ".").repeat(3) + "b".repeat(61);
		int before = storedLinkCount();
		for (var entry : invalidAuthorities(label, host).entrySet()) {
			String body = json.writeValueAsString(new CreateShortLinkRequest(entry.getKey()));
			var response = api.createLink(body);
			var problem = assertProblem(response, 400);
			assertThat(problem.get("errorCode").asString()).isEqualTo(entry.getValue().code());
			assertThat(problem.get("position").asInt()).isEqualTo(entry.getValue().position());
			assertThat(response.body()).doesNotContain(entry.getKey(), "name:password");
		}
		assertThat(storedLinkCount()).isEqualTo(before);

		String target = "https://" + host + ".:443/münchen";
		assertRedirectsToEncodedUrl(target, URI.create(target).toASCIIString());
	}

	private int storedLinkCount() {
		return jdbc.sql("SELECT count(*) FROM short_links").query(Integer.class).single();
	}

	private record ExpectedError(String code, int position) {}

	private static Map<String, ExpectedError> invalidAuthorities(String label, String host) {
		return Map.of(
				"https://bad host.example/münchen", new ExpectedError("INVALID_HOST", 12),
				"https://example..org", new ExpectedError("INVALID_HOST", 17),
				"https://" + host + "b.", new ExpectedError("HOST_TOO_LONG", 262),
				"https://" + "x".repeat(512) + ".com/münchen", new ExpectedError("HOST_TOO_LONG", 262),
				"https://" + label + "a.com", new ExpectedError("DOMAIN_LABEL_TOO_LONG", 72),
				"https://example.org:abc", new ExpectedError("INVALID_PORT", 21),
				"ftp://example.org", new ExpectedError("INVALID_SCHEME", 1),
				"https://name:password@example.org", new ExpectedError("INVALID_USER_INFO", 22));
	}

	private void assertRedirectsToEncodedUrl(String target, String encoded) throws Exception {
		String body = json.writeValueAsString(new CreateShortLinkRequest(target));
		var created = api.createLink(body);
		assertThat(created.statusCode()).isEqualTo(201);
		var link = json.readValue(created.body(), ShortLinkResponse.class);
		var redirect = api.get(link.shortUrl().getPath());
		assertThat(redirect.statusCode()).isEqualTo(302);
		assertThat(redirect.headers().firstValue("Location")).contains(encoded);
	}

	@Test
	@DirtiesContext
	void rejectsHostsThatBrowsersCannotOpenBeforeInserting() throws Exception {
		var targets = List.of("https://1234567890123/page", "http://[fe80::1%25en0]/course");
		for (String target : targets) {
			String body = json.writeValueAsString(new CreateShortLinkRequest(target));
			var problem = assertProblem(api.createLink(body), 400);
			assertThat(problem.get("errorCode").asString()).isEqualTo("INVALID_HOST");
			assertThat(testLinks.countForTarget(target)).isZero();
		}
	}

	@Test
	@DirtiesContext
	void rejectsInvalidRequestsWithProblemDetails() throws Exception {
		assertThat(assertProblem(api.createLink("{"), 400).has("errorCode")).isFalse();
		var invalidUrl = assertProblem(api.createLink("{\"targetUrl\":\"https://example.org/bad path\"}"), 400);
		assertThat(invalidUrl.get("errorCode").asString()).isEqualTo("INVALID_URL");
		assertThat(invalidUrl.get("position").asInt()).isEqualTo(24);
		assertThat(invalidUrl.get("detail").asString()).isEqualTo("The target URL is malformed.");
		var scheme = assertProblem(api.createLink("{\"targetUrl\":\"file:///tmp/x\"}"), 400);
		assertThat(scheme.get("errorCode").asString()).isEqualTo("INVALID_SCHEME");

		assertUrlTooLongProblem();
		for (String body : List.of("{}", "{\"targetUrl\":\"   \"}")) {
			var problem = assertProblem(api.createLink(body), 400);
			assertThat(problem.get("errorCode").asString()).isEqualTo("INVALID_URL");
			assertThat(problem.get("detail").asString()).isEqualTo("Invalid request content.");
		}
	}

	private void assertUrlTooLongProblem() throws Exception {
		String prefix = "https://example.com/";
		String tooLong = prefix + "x".repeat(2049 - prefix.length());
		String bodyWithLongUrl = json.writeValueAsString(new CreateShortLinkRequest(tooLong));
		var tooLongProblem = assertProblem(api.createLink(bodyWithLongUrl), 400);
		assertThat(tooLongProblem.get("errorCode").asString()).isEqualTo("URL_TOO_LONG");
		assertThat(tooLongProblem.get("position").asInt()).isEqualTo(2049);
		assertThat(tooLongProblem.get("actualLength").asInt()).isEqualTo(2049);
		assertThat(tooLongProblem.get("maxLength").asInt()).isEqualTo(2048);
		assertThat(tooLongProblem.get("detail").asString()).contains("2,048 characters");
	}

	@Test
	void missingAndMalformedCodesHaveTheSameNonCacheableResponse() throws Exception {
		for (String path : List.of("/r/NoHit001", "/r/invalid!")) {
			HttpResponse<String> response = api.get(path);
			assertThat(assertProblem(response, 404).get("errorCode").asString()).isEqualTo("LINK_NOT_FOUND");
			assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
		}
	}
}
