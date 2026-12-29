package com.example.shortener.link;

import java.net.URI;
import java.util.Objects;
import java.util.UUID;

/** The destination and its settings stay the same across generated-code retries. */
record LinkDraft(URI targetUrl, LinkLifetime lifetime, LinkTitle title, UUID owner) {
	LinkDraft {
		Objects.requireNonNull(targetUrl);
		Objects.requireNonNull(lifetime);
		Objects.requireNonNull(title);
		Objects.requireNonNull(owner);
	}

	String encodedTarget() {
		return targetUrl.toASCIIString();
	}
}
