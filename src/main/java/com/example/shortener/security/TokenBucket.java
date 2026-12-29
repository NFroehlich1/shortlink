package com.example.shortener.security;

import java.time.Duration;
import java.util.function.LongSupplier;

/** One bounded bucket per quota. Elapsed time comes from a monotonic clock. */
final class TokenBucket {
	private static final long NANOS_PER_SECOND = Duration.ofSeconds(1).toNanos();

	private final int capacity;
	private final long refillNanos;
	private final LongSupplier nanoClock;
	private long lastRefillNanos;
	private int tokens;

	TokenBucket(int capacity, Duration interval, LongSupplier nanoClock) {
		this.capacity = capacity;
		this.refillNanos = interval.toNanos();
		this.nanoClock = nanoClock;
		this.lastRefillNanos = nanoClock.getAsLong();
		this.tokens = capacity;
	}

	/** Returns zero on success, otherwise the wait in whole seconds for Retry-After. */
	synchronized long acquire() {
		long nowNanos = nanoClock.getAsLong();
		long elapsedNanos = nowNanos - lastRefillNanos;
		if (elapsedNanos >= refillNanos) {
			long refills = elapsedNanos / refillNanos;
			tokens = (int) Math.min(capacity, tokens + refills);
			lastRefillNanos += refills * refillNanos;
		}
		if (tokens == 0) {
			return Math.ceilDiv(refillNanos - (nowNanos - lastRefillNanos), NANOS_PER_SECOND);
		}
		if (tokens == capacity) {
			lastRefillNanos = nowNanos;
		}
		tokens--;
		return 0;
	}
}
