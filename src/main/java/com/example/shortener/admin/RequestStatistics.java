package com.example.shortener.admin;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import com.example.shortener.config.ApiRoutes;
import com.example.shortener.config.MetricNames;
import com.fasterxml.jackson.annotation.JsonProperty;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
class RequestStatistics {
	private static final Pattern HTTP_STATUS = Pattern.compile("[1-5][0-9]{2}");

	private final MeterRegistry meters;
	private final TrafficHistory history;

	RequestStatistics(MeterRegistry meters) {
		this.meters = meters;
		this.history = new TrafficHistory(currentTimeMillis());
	}

	record Snapshot(@JsonProperty("timestamp") long timestampMillis, RedirectLatency latency, List<Endpoint> endpoints, List<Issue> issues,
			List<TrafficHistory.Minute> traffic) {}
	record Endpoint(String method, String path, long count, long success, long redirects, long clientErrors,
			long serverErrors, double meanMs) {}
	record Issue(int status, String code, long count) {}

	// Both operations read the counters and the history under the same lock.
	@Scheduled(cron = "0 * * * * *")
	synchronized void recordMinuteStart() {
		long timestampMillis = currentTimeMillis();
		var samples = readLinkRequests();
		history.recordMinuteStart(countTraffic(timestampMillis, samples));
	}

	synchronized Snapshot collect() {
		long timestampMillis = currentTimeMillis();
		var samples = readLinkRequests();
		var current = countTraffic(timestampMillis, samples);
		var breakdown = new RequestBreakdown();
		for (var sample : samples) breakdown.add(sample);

		return new Snapshot(timestampMillis, breakdown.redirectLatency(), breakdown.endpoints(),
				breakdown.issuesByFrequency(), history.trafficByMinute(current));
	}

	// Read each count once so the chart and endpoint rows use the same sample.
	private List<RequestSample> readLinkRequests() {
		var samples = new ArrayList<RequestSample>();
		for (var timer : meters.find(MetricNames.HTTP_REQUESTS).timers()) {
			var tags = timer.getId();
			String path = tags.getTag("uri");
			String status = tags.getTag("status");
			if (!ApiRoutes.isLinkRequest(path) || tags.getTag("method") == null) continue;
			if (status == null || !HTTP_STATUS.matcher(status).matches()) continue;

			long count = timer.count();
			if (count <= 0) continue;
			int statusCode = Integer.parseInt(status);
			samples.add(new RequestSample(timer, statusCode, count));
		}
		return samples;
	}

	private static TrafficHistory.CounterReading countTraffic(long timestampMillis, List<RequestSample> samples) {
		long totalRequests = 0;
		long totalErrors = 0;
		for (var sample : samples) {
			totalRequests += sample.count();
			if (sample.isError()) totalErrors += sample.count();
		}
		return new TrafficHistory.CounterReading(timestampMillis, totalRequests, totalErrors);
	}

	private record RequestSample(Timer timer, int status, long count) {
		Route route() {
			var tags = timer.getId();
			return new Route(tags.getTag("method"), tags.getTag("uri"));
		}

		boolean isError() {
			return status >= HttpStatus.BAD_REQUEST.value();
		}

		ErrorKey errorKey() {
			String code = timer.getId().getTag(MetricNames.ERROR_CODE_TAG);
			return new ErrorKey(status, code == null ? MetricNames.NO_ERROR_CODE : code);
		}
	}

	private static final class RequestBreakdown {
		private final Map<Route, EndpointTotals> totalsByRoute = new TreeMap<>(
				Comparator.comparing(Route::path).thenComparing(Route::method));
		private final Map<ErrorKey, Long> countsByError = new TreeMap<>(
				Comparator.comparingInt(ErrorKey::status).thenComparing(ErrorKey::code));
		private final List<Timer> successfulRedirects = new ArrayList<>();

		void add(RequestSample sample) {
			Route route = sample.route();
			var totals = totalsByRoute.computeIfAbsent(route, _ -> new EndpointTotals());
			totals.add(sample);
			if (sample.isError()) countsByError.merge(sample.errorKey(), sample.count(), Long::sum);
			if (route.isRedirect() && sample.status() == HttpStatus.FOUND.value()) successfulRedirects.add(sample.timer());
		}

		List<Endpoint> endpoints() {
			var endpoints = new ArrayList<Endpoint>();
			totalsByRoute.forEach((route, totals) -> endpoints.add(totals.toEndpoint(route)));
			return endpoints;
		}

		List<Issue> issuesByFrequency() {
			var issues = new ArrayList<Issue>();
			countsByError.forEach((error, count) -> issues.add(error.toIssue(count)));
			issues.sort(Comparator.comparingLong(Issue::count).reversed());
			return issues;
		}

		RedirectLatency redirectLatency() {
			return RedirectLatency.from(successfulRedirects);
		}
	}

	private long currentTimeMillis() {
		return meters.config().clock().wallTime();
	}

	private record Route(String method, String path) {
		boolean isRedirect() {
			return "GET".equals(method) && ApiRoutes.REDIRECT.equals(path);
		}
	}
	private record ErrorKey(int status, String code) {
		Issue toIssue(long count) {
			return new Issue(status, code, count);
		}
	}

	private static final class EndpointTotals {
		private long requestCount;
		private long success;
		private long redirects;
		private long clientErrors;
		private long serverErrors;
		private double totalMillis;

		void add(RequestSample sample) {
			long requests = sample.count();
			requestCount += requests;
			totalMillis += sample.timer().totalTime(TimeUnit.MILLISECONDS);
			int statusFamily = sample.status() / 100;
			switch (statusFamily) {
				case 2 -> success += requests;
				case 3 -> redirects += requests;
				case 4 -> clientErrors += requests;
				case 5 -> serverErrors += requests;
			}
		}

		Endpoint toEndpoint(Route route) {
			double meanMillis = totalMillis / requestCount;
			return new Endpoint(route.method(), route.path(), requestCount, success, redirects,
					clientErrors, serverErrors, meanMillis);
		}
	}
}
