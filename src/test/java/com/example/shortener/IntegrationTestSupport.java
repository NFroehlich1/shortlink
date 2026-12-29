package com.example.shortener;

import org.springframework.context.annotation.Import;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import com.example.shortener.database.TestDatabase;

@Import({TestDatabase.class, TestLinks.class})
public abstract class IntegrationTestSupport {
	static final String GOOGLE_SECRET_PROPERTY = "app.google.client-secret";

	@DynamicPropertySource
	static void registerTestProperties(DynamicPropertyRegistry properties) {
		properties.add(GOOGLE_SECRET_PROPERTY, () -> "only-for-the-local-issuer");
		properties.add("server.address", () -> "127.0.0.1");
		// A developer's real alert destination must never receive test incidents.
		properties.add("app.security-alert-webhook", () -> "");
	}
}
