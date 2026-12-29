package com.example.shortener.config;

/** URI.getPort() returns -1 when the address uses the scheme's default port. */
public final class WebPort {
	public static final int MAX_VALUE = 65_535;

	private WebPort() {}

	public static boolean isValidOrAbsent(int port) {
		return port == -1 || (port >= 1 && port <= MAX_VALUE);
	}
}
