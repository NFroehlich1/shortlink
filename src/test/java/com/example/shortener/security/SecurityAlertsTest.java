package com.example.shortener.security;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.AutoClose;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@ExtendWith(OutputCaptureExtension.class)
class SecurityAlertsTest {
	private final JsonMapper json = new JsonMapper();
	@AutoClose private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
	private final Queue<String> received = new ConcurrentLinkedQueue<>();
	private final Queue<Integer> responses = new ConcurrentLinkedQueue<>();
	private HttpServer receiver;
	@AutoClose private SecurityAlertWebhook webhook;
	private SecurityAlerts alerts;

	@BeforeEach
	void listenOnLoopback() throws IOException {
		receiver = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		receiver.createContext("/", this::receive);
		receiver.start();
		String address = "http://127.0.0.1:" + receiver.getAddress().getPort() + "/private-hook";
		webhook = new SecurityAlertWebhook(address, json);
		alerts = new SecurityAlerts(meters, webhook);
	}

	private void receive(HttpExchange request) throws IOException {
		try (request) {
			if (!request.getRequestMethod().equals("POST") || !request.getRequestURI().getPath().equals("/private-hook")) {
				received.add("Unexpected request or followed redirect");
				request.sendResponseHeaders(400, -1);
				return;
			}
			received.add(new String(request.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
			Integer status = responses.poll();
			if (status != null && status == 307) request.getResponseHeaders().set("Location", "/wrong-destination");
			request.sendResponseHeaders(status == null ? 204 : status, -1);
		}
	}

	@AfterEach
	void stopReceiver() {
		receiver.stop(0);
	}

	@Test
	void reportsOneFailureBurstAcrossMinuteBoundariesAndOneRecovery(CapturedOutput logs) {
		for (int attempt = 0; attempt < 4; attempt++) alerts.recordFailedLogin();
		alerts.checkLastFiveMinutes();
		assertThat(received).isEmpty();

		alerts.recordFailedLogin();
		alerts.checkLastFiveMinutes();
		assertNotice("login_failures", "FIRING", 5, 5);
		for (int minute = 3; minute <= 5; minute++) alerts.checkLastFiveMinutes();
		assertThat(received).isEmpty();

		alerts.checkLastFiveMinutes();
		assertNotice("login_failures", "RESOLVED", 1, 5);
		alerts.checkLastFiveMinutes();
		assertThat(received).isEmpty();
		assertThat(logs.getAll()).contains("login_failures", "FIRING", "RESOLVED").doesNotContain("private-hook");
	}

	@Test
	void sumsEachStatusAcrossRoutesWithoutForwardingLabelsOrCountingOtherResponses() {
		recordResponses("200", 20);
		recordResponses("403", 10);
		recordResponses("401", 9);
		recordResponses("429", 9);
		alerts.checkLastFiveMinutes();
		assertThat(received).isEmpty();

		meters.timer("http.server.requests", "status", "401", "uri", "/another").record(Duration.ofMillis(1));
		alerts.checkLastFiveMinutes();
		assertNotice("http_401", "FIRING", 10, 10);
		recordResponses("429", 1);
		alerts.checkLastFiveMinutes();
		assertNotice("http_429", "FIRING", 10, 10);
		for (int minute = 4; minute <= 6; minute++) alerts.checkLastFiveMinutes();
		assertNotice("http_401", "RESOLVED", 1, 10);
		assertNotice("http_429", "RESOLVED", 1, 10);
		assertThat(received).isEmpty();
	}

	@Test
	void onlyThrottlingTriggersAnAlert(CapturedOutput logs) {
		var invalid = meters.timer("http.server.requests", "uri", "/api/links", "status", "400",
				"error_code", "INVALID_LINK_STATUS");
		int alertThreshold = 10;
		for (int request = 0; request < alertThreshold; request++) invalid.record(Duration.ofMillis(1));
		alerts.checkLastFiveMinutes();
		assertThat(received).isEmpty();

		recordResponses("429", alertThreshold - 1);
		alerts.checkLastFiveMinutes();
		assertThat(received).isEmpty();
		assertThat(logs.getAll()).doesNotContain("FIRING");

		recordResponses("429", 1);
		alerts.checkLastFiveMinutes();
		assertNotice("http_429", "FIRING", alertThreshold, alertThreshold);
		assertThat(logs.getAll()).contains("http_429", "FIRING").doesNotContain("private-hook");
	}

	@Test
	void retriesFailedDeliveryOncePerMinuteAndNeverFollowsRedirects(CapturedOutput logs) {
		responses.add(503);
		responses.add(307);
		recordResponses("401", 10);
		for (int minute = 1; minute <= 3; minute++) {
			alerts.checkLastFiveMinutes();
			assertNotice("http_401", "FIRING", 10, 10);
			assertThat(received).isEmpty();
		}
		alerts.checkLastFiveMinutes();
		assertThat(received).isEmpty();
		assertThat(logs.getAll()).contains("HTTP 503", "HTTP 307").doesNotContain("private-hook");
	}

	@Test
	void withoutADestinationOnlyTheLocalOperatorLogReceivesTheAlert(CapturedOutput logs) {
		try (var localOnly = new SecurityAlertWebhook("", json)) {
			var localAlerts = new SecurityAlerts(meters, localOnly);
			recordResponses("401", 10);
			localAlerts.checkLastFiveMinutes();
			localAlerts.checkLastFiveMinutes();
		}
		assertThat(logs.getAll()).containsOnlyOnce("signal=http_401").doesNotContain("private-input");
		assertThat(received).isEmpty();
	}

	@Test
	void aResetCounterCanRecoverAndTriggerANewIncident() {
		recordResponses("429", 15);
		alerts.checkLastFiveMinutes();
		assertNotice("http_429", "FIRING", 15, 10);
		meters.clear();
		recordResponses("429", 2);
		alerts.checkLastFiveMinutes();
		assertNotice("http_429", "RESOLVED", 2, 10);
		recordResponses("429", 8);
		alerts.checkLastFiveMinutes();
		assertNotice("http_429", "FIRING", 10, 10);
	}

	@ParameterizedTest
	@ValueSource(strings = {"http://example.org", "ftp://127.0.0.1", "https://user@example.org",
			"https://example.org:65536", "https://example.org/#fragment", "in valid"})
	void rejectsUnsafeDestinationsWithoutDisclosingTheirContents(String address) {
		assertThatThrownBy(() -> new SecurityAlertWebhook(address + "/secret", json))
				.isInstanceOf(IllegalArgumentException.class).hasMessageNotContaining("secret").hasNoCause();
	}

	private void recordResponses(String status, int count) {
		var timer = meters.timer("http.server.requests", "status", status, "uri", "/private-input");
		for (int request = 0; request < count; request++) timer.record(Duration.ofMillis(1));
	}

	private void assertNotice(String signal, String status, int count, int threshold) {
		String expected = """
				{"signal":"%s","status":"%s","count":%d,"threshold":%d,"windowMinutes":5}
				""".formatted(signal, status, count, threshold);
		assertThat(received).isNotEmpty();
		assertThat(json.readTree(received.remove())).isEqualTo(json.readTree(expected));
	}
}
