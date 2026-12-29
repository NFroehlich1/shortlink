package com.example.shortener.link;

import java.net.URI;
import java.time.Instant;
import java.util.Objects;

public record ShortLink(ShortCode code, URI targetUrl, Instant createdAt, Instant expiresAt, LinkTitle title) {
	public ShortLink {
		Objects.requireNonNull(code);
		Objects.requireNonNull(targetUrl);
		Objects.requireNonNull(createdAt);
		Objects.requireNonNull(title);
	}

	static final class DuplicateTarget extends RuntimeException {
		final ShortCode code;
		final Instant expiresAt;

		DuplicateTarget(ShortCode code, Instant expiresAt) {
			this.code = code;
			this.expiresAt = expiresAt;
		}
	}
}
