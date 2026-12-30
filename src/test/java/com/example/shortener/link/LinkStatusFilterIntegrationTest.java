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
	@Autowired ShortLinkRepository repository;

	@Test
	void filtersOwnedLinksAfterRenewal() throws Exception {
		var otherOwner = testLinks.registerOwner("other");
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at)
				SELECT owner_id, code, 'https://example.org/' || code, now() + lifetime
				FROM (VALUES
				    (:owner, 'permanent', NULL),
				    (:owner, 'soon', INTERVAL '1 hour'),
				    (:owner, 'later', INTERVAL '8 days'),
				    (:owner, 'past', INTERVAL '-1 hour'),
				    (:owner, 'removed', NULL),
				    (:other, 'private', INTERVAL '1 hour'),
				    (:other, 'old', INTERVAL '-1 hour')
				) AS links(owner_id, code, lifetime)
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
	void deletedLinksLeaveBothDeadlineFilters() throws Exception {
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at) VALUES
				    (:owner, 'removePast', 'https://example.org/removePast', now() - INTERVAL '1 hour'),
				    (:owner, 'removeSoon', 'https://example.org/removeSoon', now() + INTERVAL '1 hour')
				""").param("owner", ownerId).update();
		assertThat(codes("?status=expired")).contains("removePast");
		assertThat(codes("?status=expiring-soon")).contains("removeSoon");

		for (String code : List.of("removePast", "removeSoon")) {
			var response = api.writeJson("/api/links/" + code, "DELETE", cookie, "");
			assertThat(response.statusCode()).isEqualTo(204);
		}

		assertThat(codes("?status=expired")).doesNotContain("removePast");
		assertThat(codes("?status=expiring-soon")).doesNotContain("removeSoon");
	}

	@Test
	void filtersBeforePagingWithTiedTimes() throws Exception {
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

		// A newly expired row ahead of the cursor appears when the owner refreshes.
		jdbc.sql("UPDATE short_links SET expires_at = now() WHERE code = 'link140' AND owner_id = ?")
				.param(otherOwner).update();
		var resumed = page("?status=expired&before=" + first.next(), otherCookie);
		assertThat(resumed.links()).extracting(ShortLinkResponse::code).containsExactly("link100");
		var refreshed = page("?status=expired", otherCookie);
		assertThat(refreshed.links().getFirst().code()).isEqualTo("link140");
	}

	@Test
	void rejectsUnauthorizedAndInvalidFilters() throws Exception {
		assertThat(api.get("/api/links?status=expired", "").statusCode()).isEqualTo(401);
		for (String status : List.of("", "unknown", "active&status=expired")) {
			var response = api.get("/api/links?status=" + status, cookie);
			var problem = assertProblem(response, 400);
			assertThat(problem.get("errorCode").asString()).isEqualTo("INVALID_LINK_STATUS");
			assertThat(problem.get("detail").asString()).contains("all", "active", "expiring-soon", "expired");
			assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
		}
	}

	@Test
	@Transactional
	void checksBothExpiryBoundaries() {
		startDaylightSavingInThreeDays();
		// The view shares the exact statement time. Keep deadlines on deleted rows here
		// to test the filter independently of the production trigger that clears them.
		jdbc.sql("""
				CREATE TEMP VIEW short_links AS
				SELECT users.id AS owner_id, code, 'https://example.org/' AS target_url, NULL::text AS title,
				       statement_timestamp() AS created_at, deleted_at,
				       statement_timestamp() + remaining AS expires_at
				FROM users CROSS JOIN (VALUES
				    ('now', INTERVAL '0 seconds', NULL),
				    ('week', INTERVAL '168 hours', NULL),
				    ('later', INTERVAL '168 hours 1 microsecond', NULL),
				    ('deletedPast', INTERVAL '-1 hour', now()),
				    ('deletedSoon', INTERVAL '1 hour', now())
				) AS deadlines(code, remaining, deleted_at)
				""").update();

		assertThat(matchingCodes(LinkStatusFilter.ACTIVE)).containsExactly("week", "later");
		assertThat(matchingCodes(LinkStatusFilter.EXPIRING_SOON)).containsExactly("week");
		assertThat(matchingCodes(LinkStatusFilter.EXPIRED)).containsExactly("now");
	}

	private List<String> matchingCodes(LinkStatusFilter filter) {
		return repository.findRecentLinks(ownerId, filter, null, 20).links().stream()
				.map(link -> link.code().value()).toList();
	}

	// POSIX transition days start at zero.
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
		var page = json.readValue(response.body(), ShortLinkController.LinkPage.class);
		assertThat(page.serverTimeMillis()).isPositive();
		return page;
	}
}
