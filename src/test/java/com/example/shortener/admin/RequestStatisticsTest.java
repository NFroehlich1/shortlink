package com.example.shortener.admin;

import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.MockClock;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.simple.SimpleConfig;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class RequestStatisticsTest {
	private final MockClock clock = new MockClock();
	private final SimpleMeterRegistry meters = new SimpleMeterRegistry(SimpleConfig.DEFAULT, clock);
	private final RequestStatistics statistics = new RequestStatistics(meters);

	@Test
	void countsStatusFamiliesAndAveragesEachRequestDuration() {
		recordRequests("POST", "/api/links", 400, "INVALID_HOST", 1, 2);
		recordRequests("POST", "/api/links", 201, "none", 4);
		recordRequests("POST", "/api/links", 503, "DATABASE_UNAVAILABLE", 13);
		recordRequests("POST", "/api/links", 403, "none", 5);
		recordRequests("GET", "/r/{code}", 302, "none", 10, 20, 30);

		var endpoints = statistics.collect().endpoints();
		assertThat(endpoints).extracting(RequestStatistics.Endpoint::path).containsExactly("/api/links", "/r/{code}");

		var creation = endpoints.getFirst();
		assertThat(creation.method()).isEqualTo("POST");
		assertThat(creation.count()).isEqualTo(5);
		assertThat(creation.success()).isEqualTo(1);
		assertThat(creation.redirects()).isZero();
		assertThat(creation.clientErrors()).isEqualTo(3);
		assertThat(creation.serverErrors()).isEqualTo(1);
		assertThat(creation.meanMs()).isEqualTo(5.0); // 25 ms across five requests.

		var redirects = endpoints.getLast();
		assertThat(redirects.method()).isEqualTo("GET");
		assertThat(redirects.count()).isEqualTo(3);
		assertThat(redirects.redirects()).isEqualTo(3);
		assertThat(redirects.success()).isZero();
		assertThat(redirects.clientErrors()).isZero();
		assertThat(redirects.serverErrors()).isZero();
		assertThat(redirects.meanMs()).isEqualTo(20.0);
	}

	@Test
	void listsTheMostFrequentErrorsFirst() {
		recordRequests("POST", "/api/links", 400, "INVALID_HOST", 1);
		recordRequests("POST", "/api/links", 503, "DATABASE_UNAVAILABLE", 13, 14);
		recordRequests("POST", "/api/links", 403, "none", 5);
		recordRequests("POST", "/api/links", 201, "none", 4);

		assertThat(statistics.collect().issues()).containsExactly(
				new RequestStatistics.Issue(503, "DATABASE_UNAVAILABLE", 2),
				new RequestStatistics.Issue(400, "INVALID_HOST", 1),
				new RequestStatistics.Issue(403, "none", 1));
	}

	@Test
	void dashboardSessionAndConfigRequestsDoNotCountAsLinkTraffic() {
		recordRequests("GET", "/api/admin/overview", 200, "none", 30);
		recordRequests("GET", "/api/session", 200, "none", 3);
		recordRequests("GET", "/api/config", 200, "none", 2);

		var snapshot = statistics.collect();

		assertThat(snapshot.endpoints()).isEmpty();
		assertThat(snapshot.traffic()).extracting(TrafficHistory.Minute::requests).containsExactly(0L);
	}

	@Test
	void separatesTheCurrentMinuteFromThePreviousMinute() {
		recordRequests("GET", "/r/{code}", 302, "none", 10, 20, 30);
		recordRequests("POST", "/api/links", 400, "INVALID_HOST", 1, 2);
		clock.add(1, TimeUnit.MINUTES);
		statistics.recordMinuteStart();

		recordRequests("POST", "/api/links", 201, "none", 4);
		recordRequests("POST", "/api/links", 503, "DATABASE_UNAVAILABLE", 13);
		recordRequests("POST", "/api/links", 403, "none", 5);

		var traffic = statistics.collect().traffic();
		assertThat(traffic).extracting(TrafficHistory.Minute::requests).containsExactly(5L, 3L);
		assertThat(traffic).extracting(TrafficHistory.Minute::errors).containsExactly(2L, 2L);
	}

	@Test
	void measuresLatencyOnlyForSuccessfulRedirects() {
		recordRequests("GET", "/r/{code}", 404, "LINK_NOT_FOUND", 400);
		assertThat(statistics.collect().latency().p95()).isNull();

		recordRequests("GET", "/r/{code}", 302, "none", 10, 20, 30);
		assertThat(statistics.collect().latency().p95()).isBetween(25.0, 32.0);
	}

	@Test
	void doesNotAveragePercentilesFromDifferentRedirectTimers() {
		recordRequests("GET", "/r/{code}", 302, "none", 10);
		Timer.builder("http.server.requests")
				.tags("method", "GET", "uri", "/r/{code}", "status", "302", "error_code", "none", "instance", "second")
				.publishPercentiles(0.50, 0.95, 0.99)
				.register(meters).record(80, TimeUnit.MILLISECONDS);

		var snapshot = statistics.collect();
		assertThat(snapshot.latency()).isEqualTo(new RedirectLatency(null, null, null));
		assertThat(snapshot.endpoints().getFirst().count()).isEqualTo(2);
		assertThat(snapshot.traffic().getFirst().requests()).isEqualTo(2);
	}

	private void recordRequests(String method, String path, int status, String errorCode, int... durationsMillis) {
		Timer timer = Timer.builder("http.server.requests")
				.tags("method", method, "uri", path, "status", Integer.toString(status), "error_code", errorCode)
				.publishPercentiles(0.50, 0.95, 0.99)
				.register(meters);
		for (int duration : durationsMillis) timer.record(duration, TimeUnit.MILLISECONDS);
	}
}
