package com.example.shortener.security;

import java.util.UUID;
import java.util.concurrent.TimeUnit;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;

public final class UserSession {
	static final String DEADLINE = UserSession.class.getName() + ".deadline";
	private static final String IDENTITY = UserSession.class.getName() + ".identity";

	private UserSession() {}

	// The browser can detect a different login in another tab without receiving a session cookie or user ID.
	private record Identity(UUID owner, UUID viewId) {}

	record State(long remainingSeconds, UUID owner, UUID viewId) {
		private static final State SIGNED_OUT = new State(0, null, null);

		// A stale tab may still have a draft when another account signs in.
		boolean matchesView(HttpServletRequest request) {
			String expected = request.getHeader("X-Session-View");
			return expected == null || expected.equals(String.valueOf(viewId));
		}
	}

	public static UUID owner(HttpServletRequest request) {
		return current(request).owner();
	}

	// Cookies are shared across ports. Require an exact same-origin browser request, even on loopback.
	static boolean trusted(HttpServletRequest request) {
		var sites = request.getHeaders("Sec-Fetch-Site");
		if (!sites.hasMoreElements() || !"same-origin".equals(sites.nextElement()) || sites.hasMoreElements()) {
			return false;
		}
		return request.isSecure() || switch (request.getServerName()) {
			case "localhost", "127.0.0.1", "[::1]", "::1" -> true;
			default -> false;
		};
	}

	static State current(HttpServletRequest request) {
		if (!trusted(request)) return State.SIGNED_OUT;
		try {
			var session = request.getSession(false);
			if (session == null || !(session.getAttribute(DEADLINE) instanceof Long deadlineNanos)) return State.SIGNED_OUT;

			long remainingNanos = deadlineNanos - System.nanoTime();
			if (remainingNanos <= 0) {
				session.invalidate();
				return State.SIGNED_OUT;
			}
			long seconds = Math.ceilDiv(remainingNanos, TimeUnit.SECONDS.toNanos(1));
			if (!(session.getAttribute(IDENTITY) instanceof Identity identity)) return State.SIGNED_OUT;
			return new State(seconds, identity.owner(), identity.viewId());
		} catch (IllegalStateException ignored) {
			// A concurrent logout or container timeout invalidated this session.
			return State.SIGNED_OUT;
		}
	}

	static void signIn(HttpServletRequest request, UUID owner) {
		start(request).setAttribute(IDENTITY, new Identity(owner, UUID.randomUUID()));
	}

	private static HttpSession start(HttpServletRequest request) {
		end(request);
		var session = request.getSession(true);
		int timeoutSeconds = session.getMaxInactiveInterval();
		// The container's idle timeout alone would renew the grant on every request.
		long deadlineNanos = System.nanoTime() + TimeUnit.SECONDS.toNanos(timeoutSeconds);
		session.setAttribute(DEADLINE, deadlineNanos);
		return session;
	}

	static void end(HttpServletRequest request) {
		var session = request.getSession(false);
		if (session != null) session.invalidate();
	}
}
