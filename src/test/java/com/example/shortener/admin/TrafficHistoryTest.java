package com.example.shortener.admin;

import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class TrafficHistoryTest {
	private static final long MILLIS_PER_MINUTE = TimeUnit.MINUTES.toMillis(1);
	private static final long HALF_SECOND_MILLIS = 500;
	private final TrafficHistory history = new TrafficHistory(0);

	@Test
	void subtractsConsecutiveCounterReadingsToGetTrafficPerMinute() {
		history.recordMinuteStart(new TrafficHistory.CounterReading(MILLIS_PER_MINUTE, 10, 1));
		var current = new TrafficHistory.CounterReading(2 * MILLIS_PER_MINUTE, 14, 3);

		assertThat(history.trafficByMinute(current))
				.as("Consecutive minutes must stay separate")
				.containsExactly(
						new TrafficHistory.Minute(0, 10, 1),
						new TrafficHistory.Minute(MILLIS_PER_MINUTE, 4, 2));
	}

	@Test
	void keepsTheLastThirtyMinutesIncludingTheCurrentMinute() {
		for (int minute = 1; minute <= 90; minute++) {
			history.recordMinuteStart(new TrafficHistory.CounterReading(minute * MILLIS_PER_MINUTE, 2L * minute, minute));
		}

		var current = new TrafficHistory.CounterReading(90 * MILLIS_PER_MINUTE + TimeUnit.SECONDS.toMillis(2), 180, 90);
		var minutes = history.trafficByMinute(current);

		assertThat(minutes).hasSize(30);
		assertThat(minutes.getFirst()).isEqualTo(new TrafficHistory.Minute(61 * MILLIS_PER_MINUTE, 2, 1));
		assertThat(minutes.getLast()).isEqualTo(new TrafficHistory.Minute(90 * MILLIS_PER_MINUTE, 0, 0));
	}

	@Test
	void startsOverAfterAMissedMinute() {
		history.recordMinuteStart(new TrafficHistory.CounterReading(MILLIS_PER_MINUTE, 10, 1));
		history.recordMinuteStart(new TrafficHistory.CounterReading(3 * MILLIS_PER_MINUTE, 30, 3));
		var current = new TrafficHistory.CounterReading(3 * MILLIS_PER_MINUTE + HALF_SECOND_MILLIS, 32, 4);

		assertThat(history.trafficByMinute(current)).containsExactly(new TrafficHistory.Minute(3 * MILLIS_PER_MINUTE, 2, 1));
	}
}
