package com.example.shortener.security;

import java.io.IOException;

import com.example.shortener.config.ApiRoutes;
import com.example.shortener.config.ShortenerProperties;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.web.servlet.ServletContextInitializer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.dao.DataAccessException;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.config.oauth2.client.CommonOAuth2Provider;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClient;
import org.springframework.security.oauth2.client.oidc.userinfo.OidcUserService;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizedClientRepository;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.oidc.user.OidcUser;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.AuthenticationSuccessHandler;

@Configuration(proxyBeanMethods = false)
class GoogleLogin {
	private static final Logger log = LoggerFactory.getLogger(GoogleLogin.class);
	private final SecurityAlerts alerts;

	GoogleLogin(SecurityAlerts alerts) {
		this.alerts = alerts;
	}

	@Bean
	@ConditionalOnProperty(name = "server.address", havingValue = "127.0.0.1")
	ServletContextInitializer loopbackCookieName(ShortenerProperties app) {
		return context -> {
			// Safari accepts Secure on HTTP localhost but rejects the __Secure- name prefix.
			var origin = app.publicBaseUrl();
			if ("http".equalsIgnoreCase(origin.getScheme()) && "localhost".equalsIgnoreCase(origin.getHost())) {
				context.getSessionCookieConfig().setName("ShortlinkLocal");
			}
		};
	}

	@Bean
	@ConditionalOnProperty("app.google.client-id")
	ClientRegistrationRepository googleClients(ShortenerProperties app,
			@Value("${app.google.client-id}") String id, @Value("${app.google.client-secret}") String secret) {
		var base = app.publicBaseUrl();
		if (!"https".equalsIgnoreCase(base.getScheme()) && !"localhost".equals(base.getHost())) {
			throw new IllegalStateException("Use HTTPS or localhost for Google login.");
		}
		var google = CommonOAuth2Provider.GOOGLE.getBuilder("google")
				.clientId(id).clientSecret(secret).scope("openid", "email").issuerUri("https://accounts.google.com")
				.clientSettings(ClientRegistration.ClientSettings.builder().requireProofKey(true).build())
				.redirectUri(base.resolve(ApiRoutes.GOOGLE_CALLBACK).toString()).build();
		return new InMemoryClientRegistrationRepository(google);
	}

	@Bean
	SecurityFilterChain googleEndpoints(HttpSecurity http, ObjectProvider<ClientRegistrationRepository> clients,
			OwnerRepository owners) {
		http.securityMatcher("/oauth2/**", "/login/**")
				.requestCache(AbstractHttpConfigurer::disable)
				.sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
				.authorizeHttpRequests(auth -> auth.anyRequest().denyAll());
		var registrations = clients.getIfAvailable();
		if (registrations == null) return http.build();
		var users = new OidcUserService();
		users.setRetrieveUserInfo(request -> false);
		http.oauth2Login(login -> login.loginPage("/")
				.clientRegistrationRepository(registrations)
				.authorizationEndpoint(endpoint -> endpoint.authorizationRequestRepository(new LoginRequests()))
				.authorizedClientRepository(new LoginOnlyClients())
				.userInfoEndpoint(info -> info.oidcUserService(users))
				.failureHandler(this::handleLoginFailure)
				.successHandler(signInOwner(owners)));
		return http.build();
	}

	// Shortlink never calls Google APIs on the user's behalf. Saving the authorized client
	// would store bearer tokens and issue a session cookie before account validation.
	private static final class LoginOnlyClients implements OAuth2AuthorizedClientRepository {
		@Override
		public <T extends OAuth2AuthorizedClient> T loadAuthorizedClient(String registrationId,
				Authentication principal, HttpServletRequest request) {
			return null;
		}

		@Override
		public void saveAuthorizedClient(OAuth2AuthorizedClient client, Authentication principal,
				HttpServletRequest request, HttpServletResponse response) {}

		@Override
		public void removeAuthorizedClient(String registrationId, Authentication principal,
				HttpServletRequest request, HttpServletResponse response) {}
	}

	private void handleLoginFailure(HttpServletRequest request, HttpServletResponse response,
			AuthenticationException error) throws IOException {
		// Provider messages and callback URLs can contain credentials. Log only fixed categories.
		LoginFailure failure = error instanceof OAuth2AuthenticationException oauth
				? LoginFailure.fromProviderCode(oauth.getError().getErrorCode(), LoginRequests.failure(request))
				: LoginFailure.INTERNAL;
		if (failure != LoginFailure.CANCELLED) alerts.recordFailedLogin();
		String cause = error.getCause() == null ? "none" : error.getCause().getClass().getSimpleName();
		log.warn("Google login failed stage={} type={} cause={}", failure.logStage(), error.getClass().getSimpleName(), cause);
		response.sendRedirect("/?login=" + failure.publicReason());
	}

	private AuthenticationSuccessHandler signInOwner(OwnerRepository owners) {
		return (request, response, authentication) -> {
			if (!(authentication.getPrincipal() instanceof OidcUser user) || !hasVerifiedIdentity(user)) {
				denyLogin(response);
				return;
			}

			try {
				var owner = owners.signIn(user.getSubject(), user.getEmail());
				UserSession.signIn(request, owner);
			} catch (DataAccessException unavailable) {
				// Database errors can include the identity from the rejected row.
				alerts.recordFailedLogin();
				log.warn("Google login failed stage=account_storage");
				response.sendRedirect("/?login=failed");
				return;
			}
			response.sendRedirect("/?login=success");
		};
	}

	private void denyLogin(HttpServletResponse response) throws IOException {
		alerts.recordFailedLogin();
		response.sendRedirect("/?login=denied");
	}

	private static boolean hasVerifiedIdentity(OidcUser user) {
		return Boolean.TRUE.equals(user.getEmailVerified())
				&& user.getEmail() != null && !user.getEmail().isBlank()
				&& user.getSubject() != null && !user.getSubject().isBlank();
	}
}
