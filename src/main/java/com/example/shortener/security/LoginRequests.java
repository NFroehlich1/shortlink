package com.example.shortener.security;

import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.UUID;

import com.example.shortener.config.ApiRoutes;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.security.oauth2.client.web.AuthorizationRequestRepository;
import org.springframework.security.oauth2.core.endpoint.OAuth2AuthorizationRequest;
import org.springframework.web.util.WebUtils;

/** Only the short-lived login handshake needs to return from a different site. */
final class LoginRequests implements AuthorizationRequestRepository<OAuth2AuthorizationRequest> {
	private static final String FAILURE = LoginRequests.class.getName() + ".failure";
	private static final Duration LOGIN_LIFETIME = Duration.ofMinutes(5);
	private static final int MAX_PENDING_LOGINS = 256;
	// Bound even abandoned cookies on the callback path. Cookie names carry no authority.
	private static final int COOKIE_SLOTS = 32;
	private int nextSlot;
	private final LinkedHashMap<String, Pending> pending = new LinkedHashMap<>();

	private record Pending(OAuth2AuthorizationRequest request, String cookieName, String id, long deadlineNanos) {
		boolean hasExpired(long nowNanos) {
			return deadlineNanos - nowNanos <= 0;
		}
	}

	static LoginFailure failure(HttpServletRequest request) {
		return request.getAttribute(FAILURE) instanceof LoginFailure reason ? reason : LoginFailure.HANDSHAKE;
	}

	@Override
	public synchronized OAuth2AuthorizationRequest loadAuthorizationRequest(HttpServletRequest request) {
		var entry = pending.get(request.getParameter("state"));
		if (entry == null || entry.hasExpired(System.nanoTime())) {
			request.setAttribute(FAILURE, LoginFailure.EXPIRED);
			return null;
		}
		var cookie = WebUtils.getCookie(request, entry.cookieName());
		if (cookie == null || !entry.id().equals(cookie.getValue())) {
			request.setAttribute(FAILURE, cookie == null ? LoginFailure.COOKIE_MISSING : LoginFailure.COOKIE_MISMATCH);
			return null;
		}
		return entry.request();
	}

	@Override
	public synchronized void saveAuthorizationRequest(OAuth2AuthorizationRequest auth, HttpServletRequest request,
			HttpServletResponse response) {
		if (auth == null) {
			removeAuthorizationRequest(request, response);
			return;
		}
		long nowNanos = System.nanoTime();
		while (!pending.isEmpty()) {
			Pending oldest = pending.firstEntry().getValue();
			if (pending.size() < MAX_PENDING_LOGINS && !oldest.hasExpired(nowNanos)) break;
			pending.pollFirstEntry();
		}
		// Each attempt must keep its own binding when another tab starts a login.
		String sessionName = request.getServletContext().getSessionCookieConfig().getName();
		String cookieName = sessionName + "Login-" + nextSlot;
		long deadlineNanos = nowNanos + LOGIN_LIFETIME.toNanos();
		var entry = new Pending(auth, cookieName, UUID.randomUUID().toString(), deadlineNanos);
		nextSlot = (nextSlot + 1) % COOKIE_SLOTS;
		pending.put(auth.getState(), entry);
		cookie(response, entry.cookieName(), entry.id(), LOGIN_LIFETIME);
	}

	@Override
	public synchronized OAuth2AuthorizationRequest removeAuthorizationRequest(HttpServletRequest request,
			HttpServletResponse response) {
		var auth = loadAuthorizationRequest(request);
		if (auth != null) {
			var entry = pending.remove(auth.getState());
			cookie(response, entry.cookieName(), "", Duration.ZERO);
		}
		return auth;
	}

	private static void cookie(HttpServletResponse response, String name, String id, Duration lifetime) {
		var cookie = ResponseCookie.from(name, id).path(ApiRoutes.GOOGLE_CALLBACK)
				.httpOnly(true).secure(true).sameSite("Lax").maxAge(lifetime).build();
		response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
	}
}
