package com.example.shortener.security;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class OwnerRepository {
	public enum Role { USER, ADMIN }

	private final JdbcClient jdbc;

	OwnerRepository(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	// Re-read the role on protected requests so revocation also affects existing sessions.
	public Role role(UUID owner) {
		return jdbc.sql("SELECT role FROM users WHERE id = :owner AND google_sub IS NOT NULL")
				.param("owner", owner).query(String.class).optional().map(Role::valueOf).orElse(Role.USER);
	}

	// Google's subject stays stable when an email changes. Concurrent first logins share one row.
	UUID signIn(String subject, String email) {
		return jdbc.sql("""
				INSERT INTO users (google_sub, email, last_login_at)
				VALUES (:subject, :email, CURRENT_TIMESTAMP)
				ON CONFLICT (google_sub) DO UPDATE
				SET email = :email, last_login_at = CURRENT_TIMESTAMP
				RETURNING id
				""").param("subject", subject).param("email", email).query(UUID.class).single();
	}
}
