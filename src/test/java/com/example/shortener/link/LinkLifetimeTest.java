package com.example.shortener.link;

import java.time.Duration;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class LinkLifetimeTest {
	private static final Duration ONE_YEAR = Duration.ofDays(365);
	private static final int ONE_YEAR_IN_MINUTES = Math.toIntExact(ONE_YEAR.toMinutes());

	@Test
	void representsTheSameDurationInMinutesHoursAndDays() {
		assertThat(LinkLifetime.parse("never")).isEqualTo(LinkLifetime.NEVER);
		assertThat(LinkLifetime.NEVER.minutes()).isZero();
		assertThat(LinkLifetime.parse("1m").minutes()).isOne();
		assertThat(LinkLifetime.parse("24h")).isEqualTo(LinkLifetime.parse("1d"));
		assertThat(LinkLifetime.parse("365d")).isEqualTo(LinkLifetime.parse(ONE_YEAR.toHours() + "h"))
				.isEqualTo(LinkLifetime.parse(ONE_YEAR_IN_MINUTES + "m"));
	}

	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = {"m", "0m", "01m", "1M", "1s", " 1h", "1d ", "1.5d", "9999999d", "2147483648m", "999999999999999999999999h"})
	void rejectsMalformedDurations(String value) {
		assertInvalidDuration(value);
	}

	private static void assertInvalidDuration(String value) {
		assertThatThrownBy(() -> LinkLifetime.parse(value)).isInstanceOf(LinkLifetime.Invalid.class);
	}

	@Test
	void rejectsOneUnitBeyondTheMaximumInEveryFormat() {
		assertInvalidDuration((ONE_YEAR_IN_MINUTES + 1) + "m");
		assertInvalidDuration((ONE_YEAR.toHours() + 1) + "h");
		assertInvalidDuration((ONE_YEAR.toDays() + 1) + "d");
	}

	@Test
	void rejectsADayCountThatWouldOverflowIntoAValidDuration() {
		long minutesToWrapAround = 1L << Integer.SIZE;
		long daysToOverflow = minutesToWrapAround / Duration.ofDays(1).toMinutes() + 1;
		assertThatThrownBy(() -> LinkLifetime.parse(daysToOverflow + "d"),
				"Reject overflow before converting days to minutes")
				.isInstanceOf(LinkLifetime.Invalid.class);
	}

	@Test
	void configuredMaximumIsRepresentableInEveryUnit() {
		Duration limit = Duration.ofDays(LinkLifetime.MAX_DAYS);
		LinkLifetime days = LinkLifetime.parse(limit.toDays() + "d");
		assertThat(LinkLifetime.parse(limit.toHours() + "h")).isEqualTo(days);
		assertThat(LinkLifetime.parse(limit.toMinutes() + "m")).isEqualTo(days);
	}

	@Test
	void directConstructionEnforcesTheSameBounds() {
		assertThatThrownBy(() -> new LinkLifetime(-1)).isInstanceOf(LinkLifetime.Invalid.class);
		assertThatThrownBy(() -> new LinkLifetime(ONE_YEAR_IN_MINUTES + 1)).isInstanceOf(LinkLifetime.Invalid.class);
	}
}
