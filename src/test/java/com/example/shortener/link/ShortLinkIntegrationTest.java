package com.example.shortener.link;

import java.net.http.HttpResponse;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.annotation.DirtiesContext;

import com.example.shortener.TestLinks;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ShortLinkIntegrationTest extends LinkApiTestSupport {
	@Autowired ShortLinkRepository repository;
	@Autowired TestLinks testLinks;

	@Test
	@DirtiesContext
	void reusesOwnActiveLinksAndPreservesTheTargetExactly() throws Exception {
		String target = "https://example.com/artikel%2Farchiv?page=2&lang=de#inhalt";
		String body = json.writeValueAsString(new CreateShortLinkRequest(target));
		HttpResponse<String> response = api.createLink(body);
		assertThat(response.statusCode()).isEqualTo(201);
		assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
		ShortLinkResponse link = json.readValue(response.body(), ShortLinkResponse.class);
		assertCreatedLink(response, link, target);
		assertRedirect(link, target);

		HttpResponse<String> second = api.createLink(body);
		var duplicate = assertProblem(second, 409);
		assertThat(duplicate.get("errorCode").asString()).isEqualTo("DUPLICATE_URL");
		assertThat(duplicate.get("shortUrl").asString()).isEqualTo(link.shortUrl().toString());
		assertThat(duplicate.get("code").asString()).isEqualTo(link.code());
		assertThat(second.headers().firstValue("Cache-Control")).contains("no-store");
		assertThat(second.body()).doesNotContain(target, "targetUrl", "owner_id");
	}

	@Test
	@DirtiesContext
	void differentQueryOrFragmentCreatesADistinctLink() throws Exception {
		String target = "https://example.com/artikel%2Farchiv?page=2&lang=de#inhalt";
		for (String url : List.of(target, target.replace("page=2", "page=3"), target.replace("#inhalt", "#intro"))) {
			String body = json.writeValueAsString(new CreateShortLinkRequest(url));
			assertThat(api.createLink(body).statusCode()).isEqualTo(201);
		}
	}

	private void assertCreatedLink(HttpResponse<String> response, ShortLinkResponse link, String target) {
		var payload = json.readTree(response.body());
		assertThat(payload.propertyNames()).containsExactlyInAnyOrder(
				"code", "shortUrl", "targetUrl", "createdAt", "expiresAt", "title");
		assertThat(payload.get("code").asString()).isEqualTo(link.code());
		assertThat(payload.get("title").isNull()).isTrue();
		assertThat(link.code()).matches("[A-Za-z0-9]{8}");
		assertThat(link.shortUrl().toString()).isEqualTo("https://short.example/r/" + link.code());
		assertThat(response.headers().firstValue("Location")).contains(link.shortUrl().toString());
		assertThat(link.targetUrl().toString()).isEqualTo(target);
		assertThat(link.createdAt()).isNotNull();
	}

	private void assertRedirect(ShortLinkResponse link, String target) throws Exception {
		HttpResponse<String> redirect = api.get(link.shortUrl().getPath());
		assertThat(redirect.statusCode()).isEqualTo(302);
		assertThat(redirect.headers().firstValue("Location")).contains(target);
		assertThat(redirect.headers().firstValue("Cache-Control")).contains("no-store");
		assertThat(redirect.headers().firstValue("Referrer-Policy")).contains("no-referrer");
		assertThat(redirect.body()).isEmpty();
	}

	@Test
	@DirtiesContext
	void anotherUserCannotDiscoverPrivateLinksAndExpiredOrDeletedLinksDoNotBlockCreation() throws Exception {
		String target = "https://example.org/shared";
		String body = json.writeValueAsString(new CreateShortLinkRequest(target));
		String other = signInOtherUser();
		var privateLink = new CreateShortLinkRequest(target, null, "Owner only", "Private1");
		var created = api.writeJson("/api/links", "POST", other, json.writeValueAsString(privateLink));
		assertThat(created.statusCode()).isEqualTo(201);
		var ownLink = createAsOwner(body);
		assertThat(ownLink.code()).isNotEqualTo("Private1");
		var repeated = api.createLink(body);
		assertThat(assertProblem(repeated, 409).get("code").asString()).isEqualTo(ownLink.code());
		assertThat(repeated.body()).doesNotContain("Private1", "Owner only");
		testLinks.expire(ownLink.code());
		var afterExpiry = createAsOwner(body);
		var replacementCode = new ShortCode(afterExpiry.code());
		assertThat(repository.delete(ownerId, replacementCode)).isTrue();
		assertThat(api.createLink(body).statusCode()).isEqualTo(201);
	}

	private ShortLinkResponse createAsOwner(String body) throws Exception {
		var response = api.createLink(body);
		assertThat(response.statusCode()).isEqualTo(201);
		return json.readValue(response.body(), ShortLinkResponse.class);
	}

	@Test
	@DirtiesContext
	void renewalHintRequiresTheOwnerAndTheExactExpiredDestination(@Autowired ShortLinkService service) throws Exception {
		var request = new CreateShortLinkRequest("https://example.org/course?q=1#intro", null, null, "course");
		service.create(request, ownerId);
		testLinks.expire("course");
		var body = json.writeValueAsString(request);
		var otherAttempt = api.writeJson("/api/links", "POST", signInOtherUser(), body);
		assertThat(assertProblem(otherAttempt, 409).get("errorCode").asString()).isEqualTo("DUPLICATE_CODE");
		assertThat(otherAttempt.body()).doesNotContain("expiredAt", "course", "shortUrl");
		var different = new CreateShortLinkRequest(request.targetUrl() + "2", null, null, "course");
		assertThatThrownBy(() -> service.create(different, ownerId))
				.isInstanceOfSatisfying(ShortCode.Taken.class, error -> assertThat(error.expiredAt).isNull());
		assertThatThrownBy(() -> service.create(request, ownerId))
				.isInstanceOfSatisfying(ShortCode.Taken.class, error -> assertThat(error.expiredAt).isNotNull());
		assertThat(api.get("/r/course").statusCode()).isEqualTo(404);
		service.delete(ownerId, "course");
		assertThatThrownBy(() -> service.create(request, ownerId))
				.isInstanceOfSatisfying(ShortCode.Taken.class, error -> assertThat(error.expiredAt).isNull());
	}

	@Test
	@DirtiesContext
	void customCodeIsUsedExactlyAndTheExistingDestinationStillTakesPrecedence() throws Exception {
		String target = "https://example.org/course?part=1#intro";
		String code = "course_recommendation";
		String body = json.writeValueAsString(new CreateShortLinkRequest(target, null, null, code));
		var created = api.createLink(body);
		assertThat(created.statusCode()).isEqualTo(201);
		assertThat(created.headers().firstValue("Location")).contains("https://short.example/r/" + code);
		assertThat(api.get("/r/" + code).headers().firstValue("Location")).contains(target);
		assertThat(assertProblem(api.createLink(body), 409).get("errorCode").asString()).isEqualTo("DUPLICATE_URL");
		var duplicate = assertProblem(api.createLink(body.replace(code, "new_alias")), 409);
		assertThat(duplicate.get("code").asString()).isEqualTo(code);
		assertThat(repository.isCodeTaken(new ShortCode("new_alias"))).isFalse();
		var conflict = api.createLink(body.replace("part=1", "part=2"));
		assertThat(assertProblem(conflict, 409).get("errorCode").asString()).isEqualTo("DUPLICATE_CODE");
		assertThat(conflict.body()).doesNotContain(code, "shortUrl", "example.org");
		assertThat(conflict.headers().firstValue("Cache-Control")).contains("no-store");
		assertThat(repository.delete(ownerId, new ShortCode(code))).isTrue();
		assertThat(assertProblem(api.createLink(body), 409).get("errorCode").asString()).isEqualTo("DUPLICATE_CODE");
		assertThat(api.get("/r/" + code).statusCode()).isEqualTo(404);
	}
}
