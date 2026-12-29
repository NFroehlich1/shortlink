package com.example.shortener.config;

/** Names shared by the components that record metrics and the dashboard that reads them. */
public final class MetricNames {
	public static final String LIST_TIMER = "shortlink.list";
	public static final String CODE_COLLISIONS = "shortlink.code.collisions";
	public static final String SHARED_LOOKUPS = "shortlink.lookup.shared";
	public static final String HTTP_REQUESTS = "http.server.requests";
	public static final String FAILED_LOGINS = "shortlink.login.failures";
	public static final String ERROR_CODE_TAG = "error_code";
	public static final String NO_ERROR_CODE = "none";

	private MetricNames() {}
}
