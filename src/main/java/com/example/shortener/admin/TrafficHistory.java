package com.example.shortener.admin;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

import com.fasterxml.jackson.annotation.JsonProperty;

/** Turns cumulative request counters into one chart entry per minute, including the current minute. */
final class TrafficHistory {
	private static final int HISTORY_MINUTES = 30;

	/** What the server has counted since startup. */
	record CounterReading(long timeMillis, long totalRequests, long totalErrors) {
		long minuteNumber() {
			return TimeUnit.MILLISECONDS.toMinutes(timeMillis);
		}

		Minute trafficSince(CounterReading previous) {
			long requests = Math.max(0, totalRequests - previous.totalRequests);
			long errors = Math.max(0, totalErrors - previous.totalErrors);
			return new Minute(previous.timeMillis, requests, errors);
		}
	}

	/** What the dashboard displays for one minute. The time is its start in epoch milliseconds. */
	record Minute(@JsonProperty("time") long startTimeMillis, long requests, long errors) {}

	private final ArrayDeque<CounterReading> minuteStarts = new ArrayDeque<>();

	TrafficHistory(long startedAtMillis) {
		minuteStarts.add(new CounterReading(startedAtMillis, 0, 0));
	}

	void recordMinuteStart(CounterReading reading) {
		// A sleeping laptop or clock change can skip a minute. Don't attribute the gap to a single minute.
		long expectedMinute = minuteStarts.getLast().minuteNumber() + 1;
		if (reading.minuteNumber() != expectedMinute) minuteStarts.clear();
		minuteStarts.addLast(reading);
		if (minuteStarts.size() > HISTORY_MINUTES) minuteStarts.removeFirst();
	}

	List<Minute> trafficByMinute(CounterReading current) {
		var minutes = new ArrayList<Minute>();
		var readings = minuteStarts.iterator();
		CounterReading previous = readings.next();
		while (readings.hasNext()) {
			CounterReading next = readings.next();
			minutes.add(next.trafficSince(previous));
			previous = next;
		}
		minutes.add(current.trafficSince(previous));
		return minutes;
	}
}
