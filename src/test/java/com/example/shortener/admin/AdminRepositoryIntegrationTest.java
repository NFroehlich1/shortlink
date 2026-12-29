package com.example.shortener.admin;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;

import com.example.shortener.IntegrationTestSupport;
import com.example.shortener.TestLinks;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@Transactional
class AdminRepositoryIntegrationTest extends IntegrationTestSupport {
	@Autowired AdminRepository repository;
	@Autowired JdbcClient jdbc;
	@Autowired TestLinks testLinks;

	@Test
	void emptyDatabaseHasZeroLinksInEveryCategory() {
		assertThat(repository.getLinkStatistics()).isEqualTo(new LinkStatistics(0, 0, 0));
	}

	@Test
	void countsEachLinkOnceIncludingDeletedLinksWhoseExpiryWasCleared() {
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at) VALUES
				    (:owner, 'permanent', 'https://example.org/1', NULL),
				    (:owner, 'temporary', 'https://example.org/2', statement_timestamp() + INTERVAL '1 day'),
				    (:owner, 'expired',   'https://example.org/3', statement_timestamp() - INTERVAL '1 day'),
				    (:owner, 'removed',   'https://example.org/4', statement_timestamp() - INTERVAL '1 day')
				""").param("owner", testLinks.registerOwner("stats")).update();
		assertThat(repository.getLinkStatistics()).isEqualTo(new LinkStatistics(2, 2, 0));

		testLinks.delete("removed");
		assertThat(repository.getLinkStatistics()).isEqualTo(new LinkStatistics(2, 1, 1));
	}

	@Test
	void expiresAtTheExactDeadline() {
		// A temporary view evaluates the deadline in the same statement as the count.
		// This avoids a race between a test insert and the repository query.
		jdbc.sql("""
				CREATE TEMP VIEW short_links AS
				SELECT statement_timestamp() AS expires_at, NULL::timestamptz AS deleted_at
				""").update();

		assertThat(repository.getLinkStatistics()).isEqualTo(new LinkStatistics(0, 1, 0));
	}

	@Test
	void renewingAnExpiredLinkMovesItBackToActive() {
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at)
				VALUES (:owner, 'renew', 'https://example.org/renew', statement_timestamp() - INTERVAL '1 day')
				""").param("owner", testLinks.registerOwner("stats")).update();
		assertThat(repository.getLinkStatistics()).isEqualTo(new LinkStatistics(0, 1, 0));

		testLinks.renewForOneDay("renew");
		assertThat(repository.getLinkStatistics()).isEqualTo(new LinkStatistics(1, 0, 0));
	}
}
