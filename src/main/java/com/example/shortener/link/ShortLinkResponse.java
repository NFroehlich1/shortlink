package com.example.shortener.link;

import java.net.URI;
import java.time.Instant;

import com.fasterxml.jackson.annotation.JsonInclude;

/** Only creation responses include shortUrl. Management responses keep the same flat JSON fields. */
public record ShortLinkResponse(String code, @JsonInclude(JsonInclude.Include.NON_NULL) URI shortUrl,
		URI targetUrl, Instant createdAt, Instant expiresAt, String title) {
	static ShortLinkResponse from(ShortLink link) {
		return from(link, null);
	}

	static ShortLinkResponse from(ShortLink link, URI shortUrl) {
		return new ShortLinkResponse(link.code().value(), shortUrl, link.targetUrl(),
				link.createdAt(), link.expiresAt(), link.title().valueOrNull());
	}
}
