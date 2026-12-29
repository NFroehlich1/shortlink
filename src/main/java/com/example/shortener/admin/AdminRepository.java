package com.example.shortener.admin;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
class AdminRepository {
	private final JdbcClient jdbc;

	AdminRepository(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	LinkStatistics getLinkStatistics() {
		return jdbc.sql("""
				SELECT count(*) FILTER (WHERE deleted_at IS NULL
				                         AND (expires_at IS NULL OR expires_at > statement_timestamp())) AS active,
				       count(*) FILTER (WHERE deleted_at IS NULL AND expires_at <= statement_timestamp()) AS expired,
				       count(deleted_at) AS deleted
				FROM short_links
				""").query(LinkStatistics.class).single();
	}
}
