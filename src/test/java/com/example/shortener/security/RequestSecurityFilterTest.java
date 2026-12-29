package com.example.shortener.security;

import java.time.Duration;
import java.util.UUID;

import jakarta.servlet.http.HttpSession;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;

class RequestSecurityFilterTest {
	private static final Duration SESSION_DURATION = Duration.ofMinutes(1);
	private static final int CREATION_QUOTA = 10;
	private static final int AVAILABILITY_QUOTA = 12;
	private static final int MANAGEMENT_QUOTA = 30;
	private static final UUID OWNER = UUID.randomUUID();

	private final RequestSecurityFilter filter = new RequestSecurityFilter(new JsonMapper());

	@Test
	void successfulRequestsNeverExtendTheSessionAndExpiryIsEnforcedByTheServer() throws Exception {
		var request = linkCreationRequest();
		request.addHeader("Sec-Fetch-Site", "same-origin");
		var session = createActiveSession();
		request.setSession(session);
		var deadline = session.getAttribute(UserSession.DEADLINE);
		assertThat(send(request).getStatus()).isEqualTo(201);
		assertThat(session.getAttribute(UserSession.DEADLINE)).isEqualTo(deadline);
		session.setAttribute(UserSession.DEADLINE, System.nanoTime() - 1);
		assertThat(send(request).getStatus()).isEqualTo(401);
		assertThat(session.isInvalid()).isTrue();
	}

	@Test
	void sessionRequiresAnUnambiguousSameOriginAndSecureTransportOutsideLocalhost() throws Exception {
		var session = createActiveSession();
		var request = linkCreationRequest();
		request.setSession(session);
		assertThat(send(request).getStatus()).isEqualTo(401);
		request.addHeader("Sec-Fetch-Site", "same-site");
		assertThat(send(request).getStatus()).isEqualTo(401);
		request.addHeader("Sec-Fetch-Site", "same-origin");
		assertThat(send(request).getStatus()).isEqualTo(401);
		request.removeHeader("Sec-Fetch-Site");
		request.addHeader("Sec-Fetch-Site", "same-origin");
		request.setServerName("example.org");
		assertThat(send(request).getStatus()).isEqualTo(401);
		request.setSecure(true);
		assertThat(send(request).getStatus()).isEqualTo(201);
	}

	@Test
	void quotasAreIsolatedByAccountAndSurviveSigningInAgain() throws Exception {
		var anonymous = linkCreationRequest();
		var first = signedInRequest(OWNER);
		for (int i = 0; i < CREATION_QUOTA; i++) {
			assertThat(send(anonymous).getStatus()).isEqualTo(401);
			assertThat(send(first).getStatus()).isEqualTo(201);
		}
		assertThat(send(anonymous).getStatus()).isEqualTo(429);
		var limited = send(signedInRequest(OWNER));
		assertThat(limited.getStatus()).isEqualTo(429);
		assertThat(limited.getHeader("Retry-After")).matches("[1-6]");
		assertThat(send(signedInRequest(UUID.randomUUID())).getStatus()).isEqualTo(201);
	}

	@Test
	void titleAndCodeChecksShareAQuotaSeparateFromManagementAndCreation() throws Exception {
		var request = new MockHttpServletRequest("POST", "/api/links/code-check");
		request.addHeader("Sec-Fetch-Site", "same-origin");
		UserSession.signIn(request, OWNER);
		setActiveDeadline(request.getSession());

		for (int i = 0; i < AVAILABILITY_QUOTA; i++) {
			assertThat(send(request).getStatus()).isEqualTo(201);
		}
		request.setRequestURI("/api/links/title-check");
		assertThat(send(request).getStatus()).isEqualTo(429);

		request.setMethod("PUT");
		request.setRequestURI("/api/links/Test0001/title");
		for (int i = 0; i < MANAGEMENT_QUOTA; i++) {
			assertThat(send(request).getStatus()).isEqualTo(201);
		}
		assertThat(send(request).getStatus()).isEqualTo(429);
		assertThat(send(signedInRequest(OWNER)).getStatus()).isEqualTo(201);
	}

	@Test
	void checksEveryContentEncodingHeader() throws Exception {
		var request = signedInRequest(OWNER);
		request.addHeader("Content-Encoding", "identity");
		request.addHeader("Content-Encoding", "gzip");
		assertThat(send(request).getStatus()).isEqualTo(415);
	}

	@Test
	void rejectsCompressedPayloadsAndSetsHsts() throws Exception {
		var request = signedInRequest(OWNER);
		request.addHeader("Content-Encoding", "gzip");
		request.setSecure(true);
		var response = send(request);
		assertThat(response.getStatus()).isEqualTo(415);
		assertThat(response.getHeader("Strict-Transport-Security")).isEqualTo("max-age=31536000");
	}

	private static MockHttpSession createActiveSession() {
		var request = signedInRequest(OWNER);
		return (MockHttpSession) request.getSession();
	}

	private static MockHttpServletRequest signedInRequest(UUID owner) {
		var request = linkCreationRequest();
		request.addHeader("Sec-Fetch-Site", "same-origin");
		UserSession.signIn(request, owner);
		setActiveDeadline(request.getSession());
		return request;
	}

	private static void setActiveDeadline(HttpSession session) {
		long deadline = System.nanoTime() + SESSION_DURATION.toNanos();
		session.setAttribute(UserSession.DEADLINE, deadline);
	}

	private static MockHttpServletRequest linkCreationRequest() {
		return new MockHttpServletRequest("POST", "/api/links");
	}

	private MockHttpServletResponse send(MockHttpServletRequest request) throws Exception {
		var response = new MockHttpServletResponse();
		filter.doFilter(request, response, (req, res) -> response.setStatus(201));
		return response;
	}
}
