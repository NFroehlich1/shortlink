package com.example.shortener.security;

import java.util.ArrayDeque;
import java.util.concurrent.TimeUnit;

import com.example.shortener.config.MetricNames;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
final class SecurityAlerts {
	private static final Logger log = LoggerFactory.getLogger(SecurityAlerts.class);
	private static final int WINDOW_MINUTES = 5;

	enum Status { FIRING, RESOLVED }
	record Notice(String signal, Status status, long count, int threshold, int windowMinutes) {}

	private final MeterRegistry meters;
	private final Counter failedLogins;
	private final SecurityAlertWebhook webhook;
	private final Rule loginFailures = new Rule("login_failures", 5);
	private final Rule unauthorized = new Rule("http_401", 10);
	private final Rule rateLimited = new Rule("http_429", 10);

	SecurityAlerts(MeterRegistry meters, SecurityAlertWebhook webhook) {
		this.meters = meters;
		this.failedLogins = meters.counter(MetricNames.FAILED_LOGINS);
		this.webhook = webhook;
	}

	void recordFailedLogin() {
		failedLogins.increment();
	}

	// Only the scheduler touches the windows. Request threads just update Micrometer.
	@Scheduled(initialDelay = 1, fixedRate = 1, timeUnit = TimeUnit.MINUTES)
	void checkLastFiveMinutes() {
		loginFailures.sample((long) failedLogins.count());
		unauthorized.sample(requestCount("401"));
		rateLimited.sample(requestCount("429"));
	}

	private long requestCount(String status) {
		return meters.find(MetricNames.HTTP_REQUESTS).tag("status", status).timers()
				.stream().mapToLong(Timer::count).sum();
	}

	private final class Rule {
		private final String signal;
		private final int threshold;
		private final ArrayDeque<Long> minuteStarts = new ArrayDeque<>();
		private boolean firing;
		private Notice pending;

		Rule(String signal, int threshold) {
			this.signal = signal;
			this.threshold = threshold;
			minuteStarts.add(0L);
		}

		void sample(long total) {
			long count = eventsInWindow(total);
			boolean aboveThreshold = count >= threshold;
			if (aboveThreshold != firing) {
				firing = aboveThreshold;
				Status status = firing ? Status.FIRING : Status.RESOLVED;
				pending = new Notice(signal, status, count, threshold, WINDOW_MINUTES);
				log.warn("Security alert {}", pending);
			}
			// Retry once per interval. A newer state supersedes a stale notification.
			if (pending != null && webhook.deliver(pending)) pending = null;
		}

		private long eventsInWindow(long total) {
			// A reset starts a new counter series. Never subtract a pre-reset reading.
			if (total < minuteStarts.getLast()) {
				minuteStarts.clear();
				minuteStarts.add(0L);
			}
			long count = total - minuteStarts.getFirst();
			minuteStarts.addLast(total);
			if (minuteStarts.size() > WINDOW_MINUTES) minuteStarts.removeFirst();
			return count;
		}
	}
}
