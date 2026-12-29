package com.example.shortener.admin;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class SystemMetricsTest {
	@Test
	void readsJvmConnectionPoolAndLinkMetrics() {
		var meters = new SimpleMeterRegistry();
		meters.gauge("jvm.threads.live", 12);
		meters.gauge("hikaricp.connections.active", 2);
		meters.gauge("hikaricp.connections.max", 10);
		meters.gauge("hikaricp.connections.pending", 0);
		meters.counter("shortlink.code.collisions").increment(4);

		var system = new SystemMetrics(meters).collect();

		assertThat(system.jvm().uptimeSeconds()).isNotNegative();
		assertThat(system.jvm().heapUsedBytes()).isPositive();
		assertThat(system.jvm().threads()).isEqualTo(12);
		assertThat(system.pool().poolActive()).isEqualTo(2);
		assertThat(system.pool().poolMax()).isEqualTo(10);
		assertThat(system.pool().poolPending()).isZero();
		assertThat(system.collisions()).isEqualTo(4);
	}

	@Test
	void distinguishesUnavailableGaugesFromZeroEvents() {
		var meters = new SimpleMeterRegistry();
		meters.gauge("process.cpu.usage", Double.NaN);
		meters.gauge("jvm.threads.live", -1);

		var system = new SystemMetrics(meters).collect();

		assertThat(system.jvm().cpuUsageRatio()).isNull();
		assertThat(system.jvm().threads()).isNull();
		assertThat(system.pool().poolActive()).isNull();
		assertThat(system.collisions()).isZero();
		assertThat(system.sharedLookups()).isZero();
	}
}
