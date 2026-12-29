package com.example.shortener.admin;

import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.MockClock;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.simple.SimpleConfig;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class AdminServiceTest {
	@Test
	void combinesLinkCountsRequestStatisticsAndSystemMetrics() {
		var links = new LinkStatistics(2, 1, 3);
		var repository = mock(AdminRepository.class);
		when(repository.getLinkStatistics()).thenReturn(links);

		var clock = new MockClock();
		var meters = new SimpleMeterRegistry(SimpleConfig.DEFAULT, clock);
		var service = new AdminService(repository, new RequestStatistics(meters), new SystemMetrics(meters));
		Timer.builder("http.server.requests")
				.tags("method", "GET", "uri", "/r/{code}", "status", "404", "error_code", "LINK_NOT_FOUND")
				.register(meters).record(8, TimeUnit.MILLISECONDS);
		meters.counter("shortlink.lookup.shared").increment(3);

		var overview = service.getOverview();

		assertThat(overview.requests().timestampMillis()).isEqualTo(clock.wallTime());
		assertThat(overview.links()).isEqualTo(links);
		assertThat(overview.system().sharedLookups()).isEqualTo(3);
		assertThat(overview.requests().endpoints()).extracting(RequestStatistics.Endpoint::path).containsExactly("/r/{code}");
		assertThat(overview.requests().issues()).containsExactly(new RequestStatistics.Issue(404, "LINK_NOT_FOUND", 1));
		assertThat(overview.requests().traffic()).extracting(TrafficHistory.Minute::errors).containsExactly(1L);
	}
}
