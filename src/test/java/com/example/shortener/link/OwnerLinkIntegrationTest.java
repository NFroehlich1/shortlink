package com.example.shortener.link;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import javax.imageio.ImageIO;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import tools.jackson.databind.ObjectMapper;

import com.example.shortener.TestLinks;
import com.example.shortener.database.TestPostgres;

import static org.assertj.core.api.Assertions.assertThat;

class OwnerLinkIntegrationTest extends GoogleLoginTestSupport {
	private static final UUID OTHER_OWNER_ID = UUID.fromString("00000000-0000-4000-8000-000000000002");
	private static final String CODE_CHECK = "/api/links/code-check";
	private static final String TITLE_CHECK = "/api/links/title-check";
	@Autowired ShortLinkRepository links;
	@Autowired JdbcClient jdbc;
	@Autowired TestLinks testLinks;
	@Autowired TestPostgres postgres;
	@Autowired ObjectMapper mapper;

	@Test
	void codeCheckReportsAvailabilityWithoutDisclosingTheTarget() throws Exception {
		String cookie = signInOwner();
		String codeCheckBody = "{\"customCode\":\"Spring_course-2026\"}";
		assertThat(api.writeJson(CODE_CHECK, "POST", "", codeCheckBody).statusCode()).isEqualTo(401);
		assertThat(api.writeJson(CODE_CHECK, "POST", cookie, "{}").statusCode()).isEqualTo(400);
		assertThat(api.writeJson(CODE_CHECK, "POST", cookie, codeCheckBody).statusCode()).isEqualTo(204);
		var link = createLink(cookie, "https://example.org/private?one=secret", "Spring_course-2026");
		assertThat(link.code()).isEqualTo("Spring_course-2026");
		assertThat(link.shortUrl().toString()).isEqualTo("http://localhost:8080/r/Spring_course-2026");
		var taken = api.writeJson(CODE_CHECK, "POST", cookie, codeCheckBody);
		assertThat(taken.statusCode()).isEqualTo(409);
		assertThat(taken.body()).contains("DUPLICATE_CODE").doesNotContain(link.code(), "private", "secret");
		assertThat(api.get("/api/links?before=" + link.code(), cookie).statusCode()).isEqualTo(200);
	}

	@Test
	void onlyTheOwnerCanChangeTheLinkOrDownloadItsQrCode() throws Exception {
		String cookie = signInOwner();
		var link = createLink(cookie, "https://example.org/qr", "OwnerQR");
		String path = "/api/links/" + link.code();

		assertThat(api.get(path + "/qr.png", "").statusCode()).isEqualTo(401);
		assertThat(api.writeJson(path + "/expiry", "PUT", "", "{}").statusCode()).isEqualTo(401);
		assertThat(api.writeJson(path, "DELETE", "", "").statusCode()).isEqualTo(401);
		var crossSite = api.browserRequest(path, cookie).setHeader("Sec-Fetch-Site", "cross-site").DELETE().build();
		assertThat(api.send(crossSite).statusCode()).isEqualTo(401);
		var shortCode = new ShortCode(link.code());
		assertThat(links.delete(OTHER_OWNER_ID, shortCode)).isFalse();
		assertThat(links.updateExpiry(OTHER_OWNER_ID, shortCode, LinkLifetime.parse("10m"))).isEmpty();
		assertThat(links.isActive(OTHER_OWNER_ID, shortCode)).isFalse();

		var png = api.getBytes(path + "/qr.png", cookie);
		assertThat(png.statusCode()).isEqualTo(200);
		assertThat(png.headers().firstValue("Content-Type")).contains("image/png");
		assertThat(png.headers().firstValue("Cache-Control")).contains("no-store");
		assertThat(decodeQrCode(png.body())).isEqualTo(link.shortUrl().toASCIIString());
	}

	private static String decodeQrCode(byte[] png) throws Exception {
		var image = ImageIO.read(new ByteArrayInputStream(png));
		int width = image.getWidth();
		int height = image.getHeight();
		assertThat(width).isEqualTo(512);
		assertThat(height).isEqualTo(512);
		int[] colors = image.getRGB(0, 0, width, height, null, 0, width);
		var pixels = new RGBLuminanceSource(width, height, colors);
		var bitmap = new BinaryBitmap(new HybridBinarizer(pixels));
		return new QRCodeReader().decode(bitmap).getText();
	}

	@Test
	void managesExpiryAndDeletionWithoutReassigningCodes() throws Exception {
		String cookie = signInOwner();
		var link = createLink(cookie, "https://example.org/expiry", "OwnerExpiry");
		assertThat(link.expiresAt()).isEqualTo(link.createdAt().plus(Duration.ofHours(1)));
		String path = "/api/links/" + link.code();
		String redirect = link.shortUrl().getPath();
		String codeCheckBody = codeCheckRequest(link);
		assertThat(api.get(redirect, "").statusCode()).isEqualTo(302);

		for (String body : new String[]{"{}", "{\"validFor\":\"0m\"}", "{\"validFor\":\"366d\"}"}) {
			var invalid = api.writeJson(path + "/expiry", "PUT", cookie, body);
			assertThat(invalid.statusCode()).isEqualTo(400);
			assertThat(invalid.body()).contains("INVALID_EXPIRY");
		}
		testLinks.expire(link.code());
		assertThat(api.writeJson(CODE_CHECK, "POST", cookie, codeCheckBody).statusCode()).isEqualTo(409);
		assertThat(api.get(redirect, "").statusCode()).isEqualTo(404);
		assertThat(api.get(path + "/qr.png", cookie).statusCode()).isEqualTo(404);
		assertThat(api.get("/api/links", cookie).body()).contains(link.code());
		var renewed = api.writeJson(path + "/expiry", "PUT", cookie, "{\"validFor\":\"never\"}");
		assertThat(renewed.statusCode()).isEqualTo(200);
		assertThat(mapper.readValue(renewed.body(), ShortLinkResponse.class).expiresAt()).isNull();
		assertThat(api.get(redirect, "").statusCode()).isEqualTo(302);
		assertDeletionReservesCodeAndRemovesTarget(cookie, link);
	}

	private String codeCheckRequest(ShortLinkResponse link) {
		return mapper.writeValueAsString(Map.of("customCode", link.code()));
	}

	private void assertDeletionReservesCodeAndRemovesTarget(String cookie, ShortLinkResponse link) throws Exception {
		String path = "/api/links/" + link.code();
		String redirect = link.shortUrl().getPath();
		String codeCheckBody = codeCheckRequest(link);
		assertThat(api.writeJson(path, "DELETE", cookie, "").statusCode()).isEqualTo(204);
		assertThat(api.writeJson(CODE_CHECK, "POST", cookie, codeCheckBody).statusCode()).isEqualTo(409);
		assertThat(api.get(redirect, "").statusCode()).isEqualTo(404);
		assertThat(api.get(path + "/qr.png", cookie).statusCode()).isEqualTo(404);
		assertThat(api.get("/api/links", cookie).body()).doesNotContain(link.code());
		assertThat(api.writeJson(path + "/expiry", "PUT", cookie, "{\"validFor\":\"7d\"}").statusCode()).isEqualTo(404);
		assertThat(api.writeJson(path, "DELETE", cookie, "").statusCode()).isEqualTo(404);
		assertThat(jdbc.sql("SELECT target_url IS NULL AND deleted_at IS NOT NULL FROM short_links WHERE code = ?")
				.param(link.code()).query(Boolean.class).single()).isTrue();
		var different = new LinkDraft(URI.create("https://example.org/different"), LinkLifetime.NEVER,
				LinkTitle.UNTITLED, signedInOwnerId());
		var reservedCode = new ShortCode(link.code());
		assertThat(links.insertIfCodeAvailable(reservedCode, different)).isEmpty();
	}

	@Test
	void duplicateUrlShowsOnlyTheOwnersLatestActiveLink(@Autowired ShortLinkService service) throws Exception {
		String cookie = signInOwner();
		insertLegacyDuplicates();

		var response = api.writeJson("/api/links", "POST", cookie, """
				{"targetUrl":"https://example.org/legacy","title":"Original","validFor":"never"}
				""");
		assertThat(response.statusCode()).isEqualTo(409);
		assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
		var problem = mapper.readTree(response.body());
		assertThat(problem.get("errorCode").asString()).isEqualTo("DUPLICATE_URL");
		assertThat(problem.get("shortUrl").asString()).isEqualTo("http://localhost:8080/r/Current1");
		assertThat(problem.get("expiresAt").asString()).isNotBlank();
		assertThat(response.body()).doesNotContain("Foreign1", "Earlier1", "Expired1", "Original", "example.org/legacy");
		var renewal = api.writeJson("/api/links/Expired1/expiry", "PUT", cookie, "{\"validFor\":\"never\"}");
		assertThat(renewal.statusCode()).isEqualTo(409);
		assertThat(renewal.headers().firstValue("Cache-Control")).contains("no-store");
		var conflict = mapper.readTree(renewal.body());
		for (String field : new String[]{"errorCode", "shortUrl", "code", "expiresAt"}) {
			assertThat(conflict.get(field)).isEqualTo(problem.get(field));
		}
		assertThat(renewal.body()).doesNotContain("Foreign1", "Earlier1", "Original", "example.org/legacy");
		assertThat(api.get("/r/Expired1", "").statusCode()).isEqualTo(404);
		// An expiry edit on an already active legacy duplicate does not activate another link.
		assertThat(service.updateExpiry(signedInOwnerId(), "Earlier1", "7d").expiresAt()).isNotNull();
		assertThat(testLinks.countForTarget("https://example.org/legacy")).isEqualTo(4);
	}

	@Test
	void managesPrivateTitlesAndKeepsTheRedirectStable() throws Exception {
		String cookie = signInOwner();
		var start = api.writeJson("/api/links", "POST", cookie, mapper.writeValueAsString(
				new CreateShortLinkRequest("https://example.org/portfolio", "1h", "  Mu\u0308nchen   Guide ")));
		assertThat(start.statusCode()).isEqualTo(201);
		var link = mapper.readValue(start.body(), ShortLinkResponse.class);
		assertThat(link.title()).isEqualTo("München Guide");
		String path = "/api/links/" + link.code() + "/title";
		String titleVariant = "mÜNCHEN  GUIDE";
		assertTitleBelongsOnlyToThisLink(cookie, link, titleVariant);

		assertRenamePreservesLink(cookie, link, start.body());
		String releasedTitle = mapper.writeValueAsString(Map.of("title", titleVariant));
		assertThat(api.writeJson(TITLE_CHECK, "POST", cookie, releasedTitle).statusCode()).isEqualTo(204);
		var clear = api.writeJson(path, "PUT", cookie, "{\"title\":\"\"}");
		assertThat(mapper.readTree(clear.body()).get("title").isNull()).isTrue();
	}

	private void assertRenamePreservesLink(String cookie, ShortLinkResponse link, String originalBody) throws Exception {
		String path = "/api/links/" + link.code() + "/title";
		var rename = api.writeJson(path, "PUT", cookie, "{\"title\":\"Winter\"}");
		var updated = mapper.readTree(rename.body());
		assertThat(updated.propertyNames()).containsExactlyInAnyOrder("code", "targetUrl", "createdAt", "expiresAt", "title");
		assertThat(updated.get("code").asString()).isEqualTo(link.code());
		assertThat(updated.get("title").asString()).isEqualTo("Winter");
		assertThat(updated.get("expiresAt")).isEqualTo(mapper.readTree(originalBody).get("expiresAt"));
		assertThat(api.get(link.shortUrl().getPath(), "").headers().firstValue("Location")).contains(link.targetUrl().toString());
	}

	private void assertTitleBelongsOnlyToThisLink(String cookie, ShortLinkResponse link, String titleVariant) throws Exception {
		String target = link.targetUrl().toString();
		String path = "/api/links/" + link.code() + "/title";
		String titleBody = mapper.writeValueAsString(Map.of("title", titleVariant));
		String excludingCurrentLink = mapper.writeValueAsString(Map.of("title", titleVariant, "excludeCode", link.code()));
		assertThat(api.writeJson(TITLE_CHECK, "POST", cookie, titleBody).statusCode()).isEqualTo(409);
		assertThat(api.writeJson(TITLE_CHECK, "POST", cookie, excludingCurrentLink).statusCode()).isEqualTo(204);
		assertThat(api.writeJson(path, "PUT", cookie, titleBody).statusCode()).isEqualTo(200);
		var conflict = api.writeJson("/api/links", "POST", cookie, mapper.writeValueAsString(
				new CreateShortLinkRequest(target + "/other", null, "münchen guide")));
		assertThat(conflict.statusCode()).isEqualTo(409);
		assertThat(conflict.body()).contains("DUPLICATE_TITLE").doesNotContain("münchen", target, link.code());
		assertThat(conflict.headers().firstValue("Cache-Control")).contains("no-store");
		var ownedCode = new ShortCode(link.code());
		assertThat(links.updateTitle(OTHER_OWNER_ID, ownedCode, new LinkTitle("Foreign"))).isEmpty();
		assertThat(api.get("/api/links", cookie).body()).contains("mÜNCHEN GUIDE");
	}

	@Test
	void invalidTitlesAreRejectedAndOnlyDeletionReleasesAnExpiredTitle() throws Exception {
		String cookie = signInOwner();
		var link = createLink(cookie, "https://example.org/seasons", "Seasons");
		String path = "/api/links/" + link.code() + "/title";
		assertThat(api.writeJson(path, "PUT", cookie, "{\"title\":\"Spring\"}").statusCode()).isEqualTo(200);

		var summerDraft = new LinkDraft(URI.create("https://example.org/summer"), LinkLifetime.NEVER,
				new LinkTitle("Summer"), signedInOwnerId());
		var second = links.insertIfCodeAvailable(new ShortCode("summer"), summerDraft).orElseThrow();
		assertThat(api.writeJson(path, "PUT", cookie, "{\"title\":\"summer\"}").statusCode()).isEqualTo(409);
		for (String invalid : new String[]{"{}", "{\"title\":null}", "{\"title\":\"x\\ny\"}"}) {
			var bad = api.writeJson(path, "PUT", cookie, invalid);
			assertThat(bad.statusCode()).isEqualTo(400);
			assertThat(bad.body()).contains("INVALID_TITLE");
		}
		assertThat(api.get("/api/links", cookie).body()).contains("Spring", "Summer");

		testLinks.expire(second.code().value());
		String summer = "{\"title\":\"Summer\"}";
		assertThat(api.writeJson(TITLE_CHECK, "POST", cookie, summer).statusCode()).isEqualTo(409);
		assertThat(api.writeJson("/api/links/" + second.code().value(), "DELETE", cookie, "").statusCode()).isEqualTo(204);
		assertThat(api.writeJson(path, "PUT", cookie, summer).statusCode()).isEqualTo(200);
		assertThat(api.writeJson("/api/links/" + second.code().value() + "/title", "PUT", cookie, summer).statusCode()).isEqualTo(404);
	}

	private ShortLinkResponse createLink(String cookie, String target, String code) throws Exception {
		var request = new CreateShortLinkRequest(target, "1h", null, code);
		var created = api.writeJson("/api/links", "POST", cookie, mapper.writeValueAsString(request));
		assertThat(created.statusCode()).isEqualTo(201);
		return mapper.readValue(created.body(), ShortLinkResponse.class);
	}

	private void insertLegacyDuplicates() throws Exception {
		try (var db = postgres.connectAsAdmin(); var sql = db.createStatement()) {
			sql.executeUpdate("""
					INSERT INTO users (id) VALUES ('%1$s');
					INSERT INTO short_links (code, target_url, owner_id, created_at)
					VALUES ('Foreign1', 'https://example.org/legacy', '%1$s', now());
					INSERT INTO short_links (owner_id, code, target_url, title, created_at, expires_at) VALUES
					    ('%2$s', 'Earlier1', 'https://example.org/legacy', NULL, now() - interval '2 days', NULL),
					    ('%2$s', 'Current1', 'https://example.org/legacy', 'Original', now() - interval '1 day', now() + interval '1 day'),
					    ('%2$s', 'Expired1', 'https://example.org/legacy', NULL, now(), now());
					""".formatted(OTHER_OWNER_ID, signedInOwnerId()));
		}
	}
}
