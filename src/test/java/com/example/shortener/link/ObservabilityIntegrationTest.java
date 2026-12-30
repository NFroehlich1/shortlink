package com.example.shortener.link;

import java.net.URI;
import java.time.Duration;
import java.util.List;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.junit.jupiter.api.AutoClose;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.server.LocalManagementPort;
import org.springframework.test.context.TestPropertySource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

@TestPropertySource(properties = {
		"management.server.port=0",
		"management.metrics.distribution.percentiles.http.server.requests=0.5,0.95,0.99"})
class ObservabilityIntegrationTest extends GoogleLoginTestSupport {
	private static final List<String> AVAILABILITY_PATHS = List.of("/api/links/code-check", "/api/links/title-check");
	@AutoClose private final TestApiClient management;
	@Autowired MeterRegistry meters;

	ObservabilityIntegrationTest(@LocalManagementPort int managementPort) {
		management = new TestApiClient(managementPort);
	}

	@Test
	void onlyExposesHealthAndMetricsOnTheSeparateListener() throws Exception {
		assertThat(management.url("/")).isNotEqualTo(api.url("/"));
		assertThat(api.get("/actuator/health").statusCode()).isEqualTo(404);
		assertThat(api.get("/actuator/metrics").statusCode()).isEqualTo(404);
		var health = management.get("/actuator/health");
		assertThat(health.statusCode()).isEqualTo(200);
		assertThat(health.body()).contains("\"status\":\"UP\"").doesNotContain("components", "details");
		assertThat(management.get("/actuator/metrics").body()).contains(
				"jvm.memory.used", "hikaricp.connections.active", "hikaricp.connections.pending");
		for (String path : new String[]{"/actuator", "/actuator/env", "/actuator/loggers",
				"/actuator/mappings", "/actuator/configprops", "/api/config"}) {
			assertThat(management.get(path).statusCode()).as(path).isEqualTo(404);
		}
	}

	@Test
	void timesEachRequestOnceIncludingSecurityRejectionsWithoutRecordingInputs() throws Exception {
		api.useSession(signInOwner());
		var created = api.createLink("{\"targetUrl\":\"https://example.org/private-target\"}");
		assertThat(created.statusCode()).isEqualTo(201);
		var path = URI.create(created.headers().firstValue("Location").orElseThrow()).getPath();
		assertThat(api.get(path).statusCode()).isEqualTo(302);
		sendInvalidRequests();
		int rejectedCreations = exhaustRejectedRequestQuota();
		await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> assertRequestCounts(rejectedCreations));
		assertPublishedMetricsDoNotContainInputs(path);
	}

	@Test
	void recordsOnlyKnownFilterLabels() throws Exception {
		var cookie = signInOwner();
		var filters = List.of("all", "active", "expired", "expiring-soon");
		for (String filter : filters) {
			assertThat(api.get("/api/links?status=" + filter, cookie).statusCode()).isEqualTo(200);
		}
		var rejected = api.get("/api/links?status=private-filter", cookie);
		assertThat(rejected.statusCode()).isEqualTo(400);
		assertThat(rejected.body()).doesNotContain("private-filter");
		await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> {
			checkCount("GET", "/api/links", "400", "INVALID_LINK_STATUS", 1);
			var timers = meters.find("shortlink.list").timers();
			assertThat(timers).extracting(timer -> timer.getId().getTag("filter"))
					.containsExactlyInAnyOrderElementsOf(filters);
			assertThat(timers).allSatisfy(timer -> {
				assertThat(timer.getId().getTags()).extracting(tag -> tag.getKey()).containsExactly("filter");
				assertThat(timer.count()).isOne();
				assertThat(timer.totalTime(timer.baseTimeUnit())).isPositive();
			});
		});
		assertThat(management.get("/actuator/metrics/http.server.requests").body())
				.contains("INVALID_LINK_STATUS").doesNotContain("private-filter");
	}

	private void sendInvalidRequests() throws Exception {
		assertThat(api.createLink("{\"targetUrl\":\"file:///private-input\"}").statusCode()).isEqualTo(400);
		assertThat(api.createLink("{").statusCode()).isEqualTo(400);
		String oversized = TestApiClient.linkRequestOfSize("https://example.org/oversized", TestApiClient.MAX_BODY_BYTES + 1);
		assertThat(api.createLink(oversized).statusCode()).isEqualTo(413);
		assertThat(api.get("/r/Test0001?secret=private-query").statusCode()).isEqualTo(404);
		assertThat(api.get("/r/Test0002").statusCode()).isEqualTo(404);
	}

	private int exhaustRejectedRequestQuota() throws Exception {
		assertThat(api.get("/api/links/Test0001/qr.png").statusCode()).isEqualTo(401);
		for (String check : AVAILABILITY_PATHS) {
			assertThat(api.writeJson(check, "POST", "", "{}").statusCode()).isEqualTo(401);
		}
		// The QR request and both availability checks share the rejected request quota.
		int remainingAttempts = TestApiClient.REJECTED_REQUEST_QUOTA - 1 - AVAILABILITY_PATHS.size();
		for (int n = 0; n < remainingAttempts; n++) {
			assertThat(api.writeJson("/api/links", "POST", "", "{}").statusCode()).isEqualTo(401);
		}
		assertThat(api.writeJson("/api/links", "POST", "", "{}").statusCode()).isEqualTo(429);

		return remainingAttempts;
	}

	private void assertRequestCounts(int rejectedCreations) {
		checkCount("POST", "/api/links", "201", "none", 1);
		checkCount("GET", "/r/{code}", "302", "none", 1);
		checkCount("POST", "/api/links", "400", "INVALID_SCHEME", 1);
		checkCount("POST", "/api/links", "400", "none", 1);
		checkCount("POST", "/api/links", "413", "none", 1);
		checkCount("GET", "/r/{code}", "404", "LINK_NOT_FOUND", 2);
		checkCount("GET", "/api/links/{code}/qr.png", "401", "SIGN_IN_REQUIRED", 1);
		for (String check : AVAILABILITY_PATHS) checkCount("POST", check, "401", "SIGN_IN_REQUIRED", 1);
		checkCount("POST", "/api/links/{code}", "401", "SIGN_IN_REQUIRED", 0);
		checkCount("POST", "/api/links", "401", "SIGN_IN_REQUIRED", rejectedCreations);
		checkCount("POST", "/api/links", "429", "RATE_LIMIT_EXCEEDED", 1);
	}

	private void assertPublishedMetricsDoNotContainInputs(String path) throws Exception {
		var summary = management.get("/actuator/metrics/http.server.requests");
		assertThat(summary.statusCode()).isEqualTo(200);
		assertThat(summary.body()).contains("INVALID_SCHEME", "RATE_LIMIT_EXCEEDED", "/r/{code}")
				.doesNotContain(TestGoogleProvider.OWNER.subject(), TestGoogleProvider.OWNER.email(), "private-input", "private-query", "private-target",
						path, "Test0001", "Test0002");
		var byError = management.get("/actuator/metrics/http.server.requests?tag=status:400&tag=error_code:INVALID_SCHEME");
		assertThat(byError.statusCode()).isEqualTo(200);
		assertThat(byError.body()).contains("\"statistic\":\"COUNT\",\"value\":1");
		assertThat(management.get("/actuator/metrics/http.server.requests.percentile").body())
				.contains("0.5", "0.95", "0.99");
	}

	private void checkCount(String method, String uri, String status, String error, long count) {
		var timers = meters.find("http.server.requests").tags("method", method, "uri", uri,
				"status", status, "error_code", error).timers();
		assertThat(timers.stream().mapToLong(Timer::count).sum()).as("%s %s %s %s", method, uri, status, error)
				.isEqualTo(count);
	}
}
