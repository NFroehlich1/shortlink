package com.example.shortener.admin;

import java.util.List;
import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.Timer;

/** Successful redirect latencies in milliseconds, unavailable when there is no unique timer. */
record RedirectLatency(Double p50, Double p95, Double p99) {
	private static final RedirectLatency UNAVAILABLE = new RedirectLatency(null, null, null);

	static RedirectLatency from(List<Timer> successfulRedirects) {
		// Percentiles cannot be added or averaged across time series.
		if (successfulRedirects.size() != 1) return UNAVAILABLE;
		var timer = successfulRedirects.getFirst();
		Double p50 = null;
		Double p95 = null;
		Double p99 = null;
		for (var percentile : timer.takeSnapshot().percentileValues()) {
			double milliseconds = percentile.value(TimeUnit.MILLISECONDS);
			if (!Double.isFinite(milliseconds) || milliseconds <= 0) continue;
			if (percentile.percentile() == 0.50) p50 = milliseconds;
			if (percentile.percentile() == 0.95) p95 = milliseconds;
			if (percentile.percentile() == 0.99) p99 = milliseconds;
		}
		return new RedirectLatency(p50, p95, p99);
	}
}
