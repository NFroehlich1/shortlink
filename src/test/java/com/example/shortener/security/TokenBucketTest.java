package com.example.shortener.security;

import java.time.Duration;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Future;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.IntStream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;

class TokenBucketTest {
	@Test
	void refillsAtExactIntervalsAndCapsAccumulatedTokens() {
		var time = new AtomicLong();
		var bucket = new TokenBucket(2, Duration.ofSeconds(6), time::get);
		assertThat(bucket.acquire()).isZero();
		assertThat(bucket.acquire()).isZero();
		assertThat(bucket.acquire()).isEqualTo(6);
		time.set(Duration.ofSeconds(6).toNanos() - 1);
		assertThat(bucket.acquire()).isEqualTo(1);
		time.set(Duration.ofSeconds(6).toNanos());
		assertThat(bucket.acquire()).isZero();
		assertThat(bucket.acquire()).as("Only one token at the refill boundary").isEqualTo(6);
		time.set(Duration.ofHours(1).toNanos());
		assertThat(bucket.acquire()).isZero();
		assertThat(bucket.acquire()).isZero();
		assertThat(bucket.acquire()).isEqualTo(6);
	}

	@ParameterizedTest(name = "Shared quota, virtual threads = {0}")
	@ValueSource(booleans = {false, true})
	void concurrentRequestsCannotOverspendTheBudget(boolean virtual) throws Exception {
		int clients = 32;
		var start = new CyclicBarrier(clients);
		var bucket = new TokenBucket(10, Duration.ofSeconds(6), () -> 0L);
		try (var workers = virtual ? Executors.newVirtualThreadPerTaskExecutor() : Executors.newFixedThreadPool(clients)) {
			var calls = IntStream.range(0, clients).mapToObj(i -> workers.submit(() -> {
				start.await(5, TimeUnit.SECONDS);
				return bucket.acquire();
			})).toList();
			assertOnlyTenAllowed(calls);
		}
	}

	private static void assertOnlyTenAllowed(List<Future<Long>> calls) throws Exception {
		int allowed = 0;
		for (var call : calls) {
			long retryAfterSeconds = call.get(5, TimeUnit.SECONDS);
			if (retryAfterSeconds == 0) allowed++;
			else assertThat(retryAfterSeconds).isEqualTo(6);
		}
		assertThat(allowed).isEqualTo(10);
	}
}
