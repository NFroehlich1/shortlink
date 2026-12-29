package com.example.shortener.security;

import java.io.IOException;
import java.time.Duration;
import java.util.Collections;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import com.example.shortener.config.ApiRoutes;
import com.example.shortener.error.ErrorCode;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.ObjectMapper;

@Component
// Run immediately after Boot's HTTP observation filter so early rejections are timed too.
@Order(Ordered.HIGHEST_PRECEDENCE + 2)
public class RequestSecurityFilter extends OncePerRequestFilter {
	private static final Set<String> AVAILABILITY_PATHS = Set.of(ApiRoutes.CHECK_TITLE, ApiRoutes.CHECK_CODE);
	private static final String POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; "
			+ "img-src 'self' data:; connect-src 'self'; base-uri 'none'; "
			+ "object-src 'none'; frame-ancestors 'none'; form-action 'self'";

	private record RateLimit(int capacity, Duration refillInterval) {
		TokenBucket newBucket() {
			return new TokenBucket(capacity, refillInterval, System::nanoTime);
		}
	}

	private static final RateLimit CREATION_LIMIT = new RateLimit(10, Duration.ofSeconds(6));
	private static final RateLimit MANAGEMENT_LIMIT = new RateLimit(30, Duration.ofSeconds(2));
	private static final RateLimit AVAILABILITY_LIMIT = new RateLimit(12, Duration.ofSeconds(1));

	private final ObjectMapper json;
	private final TokenBucket rejected = CREATION_LIMIT.newBucket();
	private final ConcurrentHashMap<UUID, AccountLimits> accounts = new ConcurrentHashMap<>();

	public RequestSecurityFilter(ObjectMapper json) {
		this.json = json;
	}

	// A new browser session must not reset the account's budget.
	private static final class AccountLimits {
		private final TokenBucket creation = CREATION_LIMIT.newBucket();
		private final TokenBucket management = MANAGEMENT_LIMIT.newBucket();
		private final TokenBucket availability = AVAILABILITY_LIMIT.newBucket();
		private long lastRequestNanos;

		TokenBucket quotaFor(HttpServletRequest request) {
			if ("POST".equals(request.getMethod())) {
				String path = request.getRequestURI();
				if (ApiRoutes.LINKS.equals(path)) return creation;
				if (AVAILABILITY_PATHS.contains(path)) return availability;
			}
			return management;
		}
	}

	private AccountLimits limitsFor(UUID owner) {
		return accounts.compute(owner, (id, existing) -> {
			var limits = existing == null ? new AccountLimits() : existing;
			limits.lastRequestNanos = System.nanoTime();
			return limits;
		});
	}

	// All buckets refill within one minute. Only discard idle accounts with a full budget.
	@Scheduled(fixedDelay = 5, timeUnit = TimeUnit.MINUTES)
	void discardIdleAccounts() {
		long now = System.nanoTime();
		long idleTimeout = Duration.ofMinutes(5).toNanos();
		accounts.keySet().forEach(owner -> accounts.computeIfPresent(owner, (id, limits) ->
				now - limits.lastRequestNanos >= idleTimeout ? null : limits));
	}

	@Override
	protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
			throws IOException, ServletException {
		setSecurityHeaders(request, response);
		if (requiresAccessCheck(request)) {
			response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
			var problem = checkAccess(request, response);
			if (problem == null) problem = checkBodyHeaders(request);
			if (problem != null) {
				reject(response, problem);
				return;
			}
		}
		chain.doFilter(request, response);
	}

	private static void setSecurityHeaders(HttpServletRequest request, HttpServletResponse response) {
		response.setHeader("Content-Security-Policy", POLICY);
		response.setHeader("X-Content-Type-Options", "nosniff");
		response.setHeader("X-Frame-Options", "DENY");
		response.setHeader("Referrer-Policy", "no-referrer");
		response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
		if (request.isSecure()) {
			response.setHeader("Strict-Transport-Security", "max-age=31536000");
		}
	}

	private static boolean requiresAccessCheck(HttpServletRequest request) {
		String path = request.getRequestURI();
		return ApiRoutes.LINKS.equals(path) || path.startsWith(ApiRoutes.LINK_PREFIX);
	}

	private ProblemDetail checkAccess(HttpServletRequest request, HttpServletResponse response) {
		var session = UserSession.current(request);
		boolean authorized = session.owner() != null && session.matchesView(request);
		TokenBucket quota = authorized ? limitsFor(session.owner()).quotaFor(request) : rejected;
		long retrySeconds = quota.acquire();
		if (retrySeconds > 0) {
			response.setHeader(HttpHeaders.RETRY_AFTER, Long.toString(retrySeconds));
			return ErrorCode.RATE_LIMIT_EXCEEDED.problem(request, "Too many requests. Try again shortly.");
		}
		if (authorized) return null;
		return ErrorCode.SIGN_IN_REQUIRED.problem(request, "Sign in with Google to create and manage links.");
	}

	private static ProblemDetail checkBodyHeaders(HttpServletRequest request) {
		if (request.getContentLengthLong() > JsonBodyLimit.MAX_BYTES) {
			return ProblemDetail.forStatusAndDetail(HttpStatus.CONTENT_TOO_LARGE, JsonBodyLimit.ERROR_MESSAGE);
		}
		var encodings = Collections.list(request.getHeaders(HttpHeaders.CONTENT_ENCODING));
		if (encodings.stream().anyMatch(value -> !"identity".equalsIgnoreCase(value))) {
			return ProblemDetail.forStatusAndDetail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Send uncompressed JSON.");
		}
		return null;
	}

	private void reject(HttpServletResponse response, ProblemDetail problem) throws IOException {
		response.setStatus(problem.getStatus());
		response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
		json.writeValue(response.getOutputStream(), problem);
	}
}
