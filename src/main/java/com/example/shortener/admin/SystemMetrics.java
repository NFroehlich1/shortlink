package com.example.shortener.admin;

import java.lang.management.ManagementFactory;
import java.util.concurrent.TimeUnit;

import com.example.shortener.config.MetricNames;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

@Component
class SystemMetrics {
	private final MeterRegistry meters;

	SystemMetrics(MeterRegistry meters) {
		this.meters = meters;
	}

	// Group values by source in Java while keeping the existing flat JSON contract.
	record Snapshot(@JsonUnwrapped Jvm jvm, @JsonUnwrapped ConnectionPool pool,
			long collisions, long sharedLookups) {}

	record Jvm(long uptimeSeconds, @JsonProperty("heapUsed") long heapUsedBytes,
			@JsonProperty("heapMax") long heapMaxBytes, @JsonProperty("cpu") Double cpuUsageRatio, Long threads) {}

	record ConnectionPool(Long poolActive, Long poolMax, Long poolPending) {}

	Snapshot collect() {
		long collisions = readCounter(MetricNames.CODE_COLLISIONS);
		long sharedLookups = readCounter(MetricNames.SHARED_LOOKUPS);
		return new Snapshot(readJvm(), readConnectionPool(), collisions, sharedLookups);
	}

	private Jvm readJvm() {
		var heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
		long uptimeMillis = ManagementFactory.getRuntimeMXBean().getUptime();
		long uptimeSeconds = TimeUnit.MILLISECONDS.toSeconds(uptimeMillis);
		Double cpuUsageRatio = readGauge("process.cpu.usage");
		Long liveThreads = readIntegerGauge("jvm.threads.live");
		return new Jvm(uptimeSeconds, heap.getUsed(), heap.getMax(), cpuUsageRatio, liveThreads);
	}

	private ConnectionPool readConnectionPool() {
		Long active = readIntegerGauge("hikaricp.connections.active");
		Long max = readIntegerGauge("hikaricp.connections.max");
		Long pending = readIntegerGauge("hikaricp.connections.pending");
		return new ConnectionPool(active, max, pending);
	}

	private Double readGauge(String name) {
		var gauge = meters.find(name).gauge();
		double value = gauge == null ? Double.NaN : gauge.value();
		return Double.isFinite(value) && value >= 0 ? value : null;
	}

	private Long readIntegerGauge(String name) {
		var value = readGauge(name);
		return value == null ? null : value.longValue();
	}

	private long readCounter(String name) {
		var counter = meters.find(name).counter();
		return counter == null ? 0 : (long) counter.count();
	}
}
