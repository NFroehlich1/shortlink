package com.example.shortener.link;

import java.net.http.HttpResponse;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

@TestPropertySource(properties = "app.public-base-url=https://short.example/")
abstract class LinkApiTestSupport extends GoogleLoginTestSupport {
	@Autowired ObjectMapper json;
	UUID ownerId;
	String cookie;

	@Override
	String sessionCookieName() {
		return "__Secure-Shortlink";
	}

	@BeforeEach
	void authenticate() throws Exception {
		cookie = signInOwner();
		api.useSession(cookie);
		ownerId = signedInOwnerId();
	}

	JsonNode assertProblem(HttpResponse<String> response, int status) {
		assertThat(response.statusCode()).isEqualTo(status);
		assertThat(response.headers().firstValue("Content-Type").orElseThrow()).startsWith("application/problem+json");
		JsonNode problem = json.readTree(response.body());
		assertThat(problem.get("status").asInt()).isEqualTo(status);
		return problem;
	}
}
