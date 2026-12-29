package com.example.shortener.config;

import java.util.List;

public final class ApiRoutes {
	public static final String API_PREFIX = "/api/";
	public static final String CONFIG = API_PREFIX + "config";
	public static final String SESSION = API_PREFIX + "session";
	public static final String ADMIN_OVERVIEW = API_PREFIX + "admin/overview";
	public static final String GOOGLE_CALLBACK = "/login/oauth2/code/google";

	public static final String LINKS = API_PREFIX + "links";
	public static final String LINK_PREFIX = LINKS + "/";
	public static final String CHECK_TITLE = LINK_PREFIX + "title-check";
	public static final String CHECK_CODE = LINK_PREFIX + "code-check";
	public static final String LINK = LINK_PREFIX + "{code}";
	public static final String LINK_TITLE = LINK + "/title";
	public static final String LINK_EXPIRY = LINK + "/expiry";
	public static final String LINK_QR = LINK + "/qr.png";

	public static final String REDIRECT_PREFIX = "/r/";
	public static final String REDIRECT = REDIRECT_PREFIX + "{code}";

	// Match fixed paths before {code} when a request is rejected before reaching a controller.
	static final List<String> LINK_OPERATIONS = List.of(
			LINKS, CHECK_TITLE, CHECK_CODE, LINK, LINK_TITLE, LINK_EXPIRY, LINK_QR);

	private ApiRoutes() {}

	public static boolean isLinkRequest(String template) {
		return template != null && (REDIRECT.equals(template) || LINK_OPERATIONS.contains(template));
	}
}
