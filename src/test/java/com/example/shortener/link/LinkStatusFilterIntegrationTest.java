package com.example.shortener.link;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;

import com.example.shortener.TestLinks;

import static org.assertj.core.api.Assertions.assertThat;

class LinkStatusFilterIntegrationTest extends LinkApiTestSupport {
	@Autowired JdbcClient jdbc;
	@Autowired TestLinks testLinks;

	@Test
	void filtersOnlyTheOwnersVisibleLinksAndReevaluatesRenewals() throws Exception {
		var otherOwner = testLinks.registerOwner("another-owner");
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at) VALUES
				(:owner, 'permanent', 'https://example.org/permanent', NULL),
				(:owner, 'soon', 'https://example.org/soon', now() + INTERVAL '1 hour'),
				(:owner, 'later', 'https://example.org/later', now() + INTERVAL '8 days'),
				(:owner, 'past', 'https://example.org/past', now() - INTERVAL '1 hour'),
				(:owner, 'removed', 'https://example.org/removed', NULL),
				(:other, 'private', 'https://example.org/private', now() + INTERVAL '1 hour'),
				(:other, 'old', 'https://example.org/old', now() - INTERVAL '1 hour')
				""").param("owner", ownerId).param("other", otherOwner).update();
		testLinks.delete("removed");

		var unfiltered = codes("");
		assertThat(unfiltered).containsExactly("soon", "permanent", "past", "later");
		assertThat(codes("?status=all")).isEqualTo(unfiltered);
		assertThat(codes("?status=active")).containsExactly("soon", "permanent", "later");
		assertThat(codes("?status=expiring-soon")).containsExactly("soon");
		assertThat(codes("?status=expired")).containsExactly("past");
		assertThat(codes("?status=active&before=private")).isEmpty();

		testLinks.renewForOneDay("past");
		assertThat(codes("?status=expired")).isEmpty();
		assertThat(codes("?status=expiring-soon")).containsExactly("soon", "past");
	}

	@Test
	void filtersBeforePagingAndBreaksCreationTimeTiesByCode() throws Exception {
		String otherCookie = signInOtherUser();
		var otherOwner = testLinks.ownerId(TestGoogleProvider.OTHER_USER.subject());
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at)
				SELECT ?, 'link' || n, 'https://example.org/' || n,
				       CASE WHEN n <= 120 THEN now() - INTERVAL '1 hour' END
				FROM generate_series(100, 140) n
				""").param(otherOwner).update();

		var first = page("?status=expired", otherCookie);
		assertThat(first.links()).hasSize(20);
		assertThat(first.links().getFirst().code()).isEqualTo("link120");
		assertThat(first.next()).isEqualTo("link101");
		var last = page("?status=expired&before=" + first.next(), otherCookie);
		assertThat(last.links()).extracting(ShortLinkResponse::code).containsExactly("link100");
		assertThat(last.next()).isNull();
	}

	@Test
	void requiresSignInAndRejectsInvalidOrAmbiguousFilters() throws Exception {
		assertThat(api.get("/api/links?status=expired", "").statusCode()).isEqualTo(401);
		for (String status : List.of("", "unknown", "active&status=expired")) {
			var response = api.get("/api/links?status=" + status, cookie);
			var problem = assertProblem(response, 400);
			assertThat(problem.get("errorCode").asString()).isEqualTo("INVALID_LINK_STATUS");
			assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
		}
	}

	@Test
	@Transactional
	void includesExactlySevenDaysButExcludesTheInstantOfExpiry(@Autowired ShortLinkRepository repository) {
		startDaylightSavingInThreeDays();
		// The view and the filter share a statement clock, avoiding a race at both boundaries.
		jdbc.sql("""
				CREATE TEMP VIEW short_links AS
				SELECT users.id AS owner_id, code, 'https://example.org/' AS target_url, NULL::text AS title,
				       statement_timestamp() AS created_at, NULL::timestamptz AS deleted_at,
				       statement_timestamp() + remaining AS expires_at
				FROM users CROSS JOIN (VALUES
				    ('now', INTERVAL '0 seconds'),
				    ('week', INTERVAL '168 hours'),
				    ('later', INTERVAL '168 hours 1 microsecond')
				) AS deadlines(code, remaining)
				""").update();

		assertThat(repository.findRecentLinks(ownerId, LinkStatusFilter.ACTIVE, null, 20))
				.extracting(link -> link.code().value()).containsExactly("week", "later");
		assertThat(repository.findRecentLinks(ownerId, LinkStatusFilter.EXPIRING_SOON, null, 20))
				.extracting(link -> link.code().value()).containsExactly("week");
		assertThat(repository.findRecentLinks(ownerId, LinkStatusFilter.EXPIRED, null, 20))
				.extracting(link -> link.code().value()).containsExactly("now");
	}

	// Put a daylight-saving jump three days from today so the real statement clock crosses it on every run.
	private void startDaylightSavingInThreeDays() {
		int transitionDay = jdbc.sql("""
				SELECT EXTRACT(DOY FROM (now() AT TIME ZONE 'UTC' + INTERVAL '3 days'))::int - 1
				""").query(Integer.class).single();
		int returnDay = (transitionDay + 30) % 365;
		String zone = "STD0DST," + transitionDay + "/2," + returnDay + "/2";
		jdbc.sql("SELECT set_config('TimeZone', ?, true)").param(zone).query(String.class).single();
		var calendarWeek = jdbc.sql("""
				SELECT EXTRACT(EPOCH FROM ((now() + INTERVAL '7 days') - now())) / 3600
				""").query(Integer.class).single();
		assertThat(calendarWeek).isEqualTo(167);
	}

	private List<String> codes(String query) throws Exception {
		return page(query, cookie).links().stream().map(ShortLinkResponse::code).toList();
	}

	private ShortLinkController.LinkPage page(String query, String session) throws Exception {
		var response = api.get("/api/links" + query, session);
		assertThat(response.statusCode()).isEqualTo(200);
		assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
		return json.readValue(response.body(), ShortLinkController.LinkPage.class);
	}
}
