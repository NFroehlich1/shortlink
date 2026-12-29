package com.example.shortener.link;

import java.net.URI;
import java.util.UUID;
import java.util.stream.Stream;

import com.example.shortener.config.ShortenerProperties;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.dao.TransientDataAccessResourceException;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

@ExtendWith(OutputCaptureExtension.class)
class ShortLinkExceptionHandlerTest {
	private static final String PRIVATE_DIAGNOSTIC = "private-backend-diagnostic";

	static Stream<Arguments> serverErrors() {
		return Stream.of(
				Arguments.of(new DataAccessResourceFailureException(PRIVATE_DIAGNOSTIC), 503, "DATABASE_UNAVAILABLE"),
				Arguments.of(new TransientDataAccessResourceException(PRIVATE_DIAGNOSTIC), 503, "DATABASE_UNAVAILABLE"),
				Arguments.of(new QueryTimeoutException(PRIVATE_DIAGNOSTIC), 503, "DATABASE_UNAVAILABLE"),
				Arguments.of(new ShortLinkService.CodeGenerationException(), 500, "CODE_GENERATION_FAILED"),
				Arguments.of(new DataIntegrityViolationException(PRIVATE_DIAGNOSTIC), 500, "INTERNAL_ERROR"),
				Arguments.of(new IllegalStateException(PRIVATE_DIAGNOSTIC), 500, "INTERNAL_ERROR"));
	}

	@ParameterizedTest
	@MethodSource("serverErrors")
	void reportsServerErrorsWithoutLeakingDetails(RuntimeException failure, int status, String code,
			CapturedOutput output) throws Exception {
		var service = mock(ShortLinkService.class);
		when(service.resolve("Private1")).thenThrow(failure);
		var properties = new ShortenerProperties(URI.create("https://short.example"));
		var mvc = MockMvcBuilders.standaloneSetup(new ShortLinkController(service, properties))
				.setControllerAdvice(new ShortLinkExceptionHandler(properties)).build();

		var response = mvc.perform(get("/r/Private1")).andReturn().getResponse();
		assertThat(response.getStatus()).isEqualTo(status);
		assertThat(response.getContentType()).startsWith("application/problem+json");
		assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store");
		String body = response.getContentAsString();
		assertThat(body).doesNotContain("private", failure.getClass().getSimpleName(), "https://example.org");
		var problem = new JsonMapper().readTree(body);
		assertThat(problem.get("status").asInt()).isEqualTo(status);
		assertThat(problem.get("errorCode").asString()).isEqualTo(code);
		String errorId = problem.get("errorId").asString();
		assertThat(errorId).satisfies(UUID::fromString);
		assertThat(output.getAll()).contains("id=" + errorId + " code=" + code)
				.doesNotContain(PRIVATE_DIAGNOSTIC, "https://example.org");
	}
}
