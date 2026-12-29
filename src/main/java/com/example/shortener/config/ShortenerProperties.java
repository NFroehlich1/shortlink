package com.example.shortener.config;

import java.net.URI;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("app")
public record ShortenerProperties(URI publicBaseUrl) {
	public ShortenerProperties {
		if (!isWebOrigin(publicBaseUrl)) {
			throw new IllegalArgumentException("app.public-base-url must be an HTTP(S) origin");
		}
	}

	private static boolean isWebOrigin(URI url) {
		if (url == null || url.getHost() == null) {
			return false;
		}
		String scheme = url.getScheme();
		boolean webScheme = "https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme);
		boolean validPort = !url.getRawAuthority().endsWith(":") && WebPort.isValidOrAbsent(url.getPort());
		return webScheme && validPort && hasNoExtraComponents(url);
	}

	private static boolean hasNoExtraComponents(URI url) {
		String path = url.getRawPath();
		boolean rootPath = path.isEmpty() || path.equals("/");
		boolean hasQueryOrFragment = url.getRawQuery() != null || url.getRawFragment() != null;
		return rootPath && url.getRawUserInfo() == null && !hasQueryOrFragment;
	}

	public URI shortUrl(String code) {
		return publicBaseUrl.resolve(ApiRoutes.REDIRECT_PREFIX + code);
	}
}
