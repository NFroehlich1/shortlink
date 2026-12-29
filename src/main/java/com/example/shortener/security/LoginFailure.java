package com.example.shortener.security;

import java.util.Locale;

/** Each internal failure maps to a fixed, safe message key for the browser. */
enum LoginFailure {
	COOKIE_MISSING("browser"),
	COOKIE_MISMATCH("browser"),
	EXPIRED("expired"),
	CANCELLED("cancelled"),
	HANDSHAKE("failed"),
	EXCHANGE("failed"),
	IDENTITY("failed"),
	PROVIDER("failed"),
	INTERNAL("failed");

	private final String publicReason;

	LoginFailure(String publicReason) {
		this.publicReason = publicReason;
	}

	String publicReason() {
		return publicReason;
	}

	String logStage() {
		return name().toLowerCase(Locale.ROOT);
	}

	static LoginFailure fromProviderCode(String code, LoginFailure handshakeFailure) {
		return switch (code) {
			case "authorization_request_not_found", "invalid_state_parameter" -> handshakeFailure;
			case "access_denied" -> CANCELLED;
			case "invalid_token_response", "invalid_grant", "invalid_client" -> EXCHANGE;
			case "invalid_id_token", "invalid_nonce", "invalid_token" -> IDENTITY;
			default -> PROVIDER;
		};
	}
}
