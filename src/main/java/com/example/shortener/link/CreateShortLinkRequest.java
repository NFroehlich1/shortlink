package com.example.shortener.link;

/**
 * Only targetUrl is required. For example, validFor = "2h" sets a two-hour lifetime.
 * The customCode appears in the public URL. The title is private to the owner.
 */
public record CreateShortLinkRequest(String targetUrl, String validFor, String title, String customCode) {
	public CreateShortLinkRequest(String targetUrl) {
		this(targetUrl, null, null, null);
	}

	public CreateShortLinkRequest(String targetUrl, String validFor, String title) {
		this(targetUrl, validFor, title, null);
	}
}
