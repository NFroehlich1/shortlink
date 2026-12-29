package com.example.shortener;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;

import static org.assertj.core.api.Assertions.assertThat;

/** Prepare database state independently of the application code under test. */
public final class TestLinks {
	private final JdbcClient jdbc;

	TestLinks(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	public UUID ownerId(String subject) {
		return jdbc.sql("SELECT id FROM users WHERE google_sub = :subject")
				.param("subject", subject).query(UUID.class).single();
	}

	public UUID registerOwner(String subject) {
		return jdbc.sql("""
				INSERT INTO users (google_sub, email, last_login_at)
				VALUES (:subject, :email, CURRENT_TIMESTAMP) RETURNING id
				""").param("subject", subject).param("email", subject + "@example.org").query(UUID.class).single();
	}

	public long countForTarget(String targetUrl) {
		return jdbc.sql("SELECT count(*) FROM short_links WHERE target_url = :target")
				.param("target", targetUrl).query(Long.class).single();
	}

	public void expire(String code) {
		update(code, "UPDATE short_links SET expires_at = statement_timestamp() WHERE code = :code");
	}

	public void renewForOneDay(String code) {
		update(code, "UPDATE short_links SET expires_at = statement_timestamp() + INTERVAL '1 day' WHERE code = :code");
	}

	public void delete(String code) {
		update(code, "UPDATE short_links SET deleted_at = statement_timestamp() WHERE code = :code");
	}

	private void update(String code, String sql) {
		int changed = jdbc.sql(sql).param("code", code).update();
		assertThat(changed).as("Expected one test link with code %s", code).isOne();
	}
}
