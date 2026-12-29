package com.example.shortener.link;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.Date;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.core.io.ClassPathResource;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import static org.assertj.core.api.Assertions.assertThat;

@TestConfiguration(proxyBeanMethods = false)
@RestController
class TestGoogleProvider {
	private static final int TEST_KEY_BITS = 2048;
	private static final int TOKEN_LIFETIME_SECONDS = 180;
	static final Account OWNER = new Account("account-1", "owner@example.org", true);
	static final Account OTHER_USER = new Account("account-2", "other@example.org", true);

	record Account(String subject, String email, boolean verified) {}
	private record Authorization(Account account, String nonce) {}

	private final Map<String, Authorization> authorizations = new ConcurrentHashMap<>();
	private HttpServer issuer;

	// Each callback can redeem its own authorization code exactly once, even across tabs.
	String authorize(Account account, String nonce) {
		String code = UUID.randomUUID().toString();
		authorizations.put(code, new Authorization(account, nonce));
		return code;
	}

	@PreDestroy
	void stop() {
		if (issuer != null) issuer.stop(0);
	}

	@GetMapping(value = "/", produces = "text/html")
	String page(@Value("${test.browser.creator:false}") boolean creatorPage) throws IOException {
		var index = new ClassPathResource("static/index.html").getContentAsString(StandardCharsets.UTF_8);
		String script = creatorPage ? "browser-test.js" : "google-test.js";
		var testModule = """
				<script type="module" src="/%s" data-max-days="%d" data-max-url-length="%d"></script>
				""".formatted(script, LinkLifetime.MAX_DAYS, TargetUrlValidator.MAX_LENGTH);
		return index.replace("</body>", testModule + "</body>");
	}

	@Bean
	@Primary
	ClientRegistrationRepository localIssuer(@Qualifier("googleClients") ClientRegistrationRepository clients) throws Exception {
		var google = clients.findByRegistrationId("google");
		assertThat(google.getRedirectUri()).isIn("http://localhost:8080/login/oauth2/code/google",
				"https://short.example/login/oauth2/code/google", "https://Short.Example:443/login/oauth2/code/google");
		assertThat(google.getProviderDetails().getIssuerUri()).isEqualTo("https://accounts.google.com");
		assertThat(URI.create(google.getProviderDetails().getAuthorizationUri()).getHost()).isEqualTo("accounts.google.com");
		issuer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		String base = "http://127.0.0.1:" + issuer.getAddress().getPort();
		var key = new RSAKeyGenerator(TEST_KEY_BITS).keyID("test").generate();
		issuer.createContext("/keys", exchange -> reply(exchange, new JWKSet(key.toPublicJWK()).toString()));
		issuer.createContext("/token", exchange -> issueToken(exchange, base, key));
		issuer.createContext("/authorize", this::authorizeOwner);
		issuer.start();
		var registration = ClientRegistration.withClientRegistration(google)
				.redirectUri("{baseUrl}/login/oauth2/code/google")
				.issuerUri(base).jwkSetUri(base + "/keys").authorizationUri(base + "/authorize").tokenUri(base + "/token")
				.build();
		return new InMemoryClientRegistrationRepository(registration);
	}

	private void issueToken(HttpExchange exchange, String base, RSAKey key) throws IOException {
		try {
			String form = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
			var body = query(form);
			if (!body.containsKey("code_verifier")) throw new IOException("Missing PKCE verifier");
			var authorization = authorizations.remove(body.get("code"));
			if (authorization == null) throw new IOException("Unknown authorization code");
			var claims = identityClaims(base, authorization);
			var header = new JWSHeader.Builder(JWSAlgorithm.RS256).keyID("test").build();
			var id = new SignedJWT(header, claims);
			id.sign(new RSASSASigner(key));
			reply(exchange, """
					{"access_token":"local-test","token_type":"Bearer","expires_in":%d,"id_token":"%s"}
					""".formatted(TOKEN_LIFETIME_SECONDS, id.serialize()));
		} catch (Exception ex) {
			throw new IOException(ex);
		}
	}

	private static JWTClaimsSet identityClaims(String issuer, Authorization authorization) {
		var account = authorization.account();
		var expiresAt = Instant.now().plusSeconds(TOKEN_LIFETIME_SECONDS);
		return new JWTClaimsSet.Builder().issuer(issuer).audience("test-client").subject(account.subject())
				.issueTime(new Date()).expirationTime(Date.from(expiresAt))
				.claim("nonce", authorization.nonce()).claim("email", account.email())
				.claim("email_verified", account.verified()).build();
	}

	private void authorizeOwner(HttpExchange exchange) throws IOException {
		try (exchange) {
			var params = query(exchange.getRequestURI().getRawQuery());
			String code = authorize(OWNER, params.get("nonce"));
			var callback = URI.create(params.get("redirect_uri"));
			if (!"localhost".equals(callback.getHost())) throw new IOException("Only localhost callbacks");
			String redirect = callback + "?code=" + code + "&state=" + params.get("state");
			exchange.getResponseHeaders().add("Location", redirect);
			exchange.sendResponseHeaders(302, -1);
		}
	}

	private static void reply(HttpExchange exchange, String body) throws IOException {
		try (exchange) {
			byte[] data = body.getBytes(StandardCharsets.UTF_8);
			exchange.getResponseHeaders().add("Content-Type", "application/json");
			exchange.sendResponseHeaders(200, data.length);
			exchange.getResponseBody().write(data);
		}
	}

	static Map<String, String> query(String value) {
		return Arrays.stream(value.split("&")).map(pair -> pair.split("=", 2))
				.collect(Collectors.toMap(pair -> pair[0], pair -> URLDecoder.decode(pair[1], StandardCharsets.UTF_8)));
	}
}
