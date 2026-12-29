package com.example.shortener.link;

import java.net.URI;
import java.time.Instant;
import java.util.Arrays;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.dao.DataAccessResourceFailureException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

// Exercise lookups through the service so writes must also invalidate pending reads.
class RedirectLookupsTest {
	private static final int RESULT_TIMEOUT_SECONDS = 3;
	private static final int RELEASE_TIMEOUT_SECONDS = 10;
	private static final URI TARGET = URI.create("https://example.org/path");
	private static final UUID OWNER = UUID.randomUUID();
	private static final LinkDraft DRAFT = new LinkDraft(TARGET, LinkLifetime.NEVER, LinkTitle.UNTITLED, OWNER);
	private static final ShortCode FREE = new ShortCode("Free0002");
	private final ShortCodeGenerator generator = mock(ShortCodeGenerator.class);
	private final ShortLinkRepository repository = mock(ShortLinkRepository.class);
	private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
	private final ShortLinkService service = new ShortLinkService(new TargetUrlValidator(), generator, repository, meters);

	@Test
	void aCommittedInsertDetachesAnEarlierMiss() throws Exception {
		var lookup = new PausedLookup();
		prepareSuccessfulInsert(FREE);
		when(repository.findTargetByCode(FREE)).thenAnswer(call -> {
			lookup.pause();
			return Optional.empty();
		}).thenReturn(Optional.of(TARGET));

		try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
			var before = workers.submit(() -> service.resolve(FREE.value()));
			try {
				lookup.awaitStart();
				var link = service.create(new CreateShortLinkRequest(TARGET.toString()), OWNER);
				var after = workers.submit(() -> service.resolve(link.code().value()));
				assertThat(after.get(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isEqualTo(TARGET);
			} finally {
				lookup.release();
			}
			assertThatThrownBy(() -> before.get(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS))
					.hasCauseInstanceOf(ShortLinkService.LinkNotFoundException.class);
		}
	}

	@ParameterizedTest(name = "A cannot evict B while C joins, virtual threads = {0}")
	@ValueSource(booleans = {false, true})
	void earlierMissCannotRemoveANewerLookup(boolean virtual) throws Exception {
		var code = new ShortCode("Free0003");
		Thread.Builder threads = virtual ? Thread.ofVirtual() : Thread.ofPlatform().daemon();
		prepareSuccessfulInsert(code);
		try (var oldLookup = new PausedLookup(); var newLookup = new PausedLookup()) {
			when(repository.findTargetByCode(code)).thenAnswer(call -> {
				oldLookup.pause();
				return Optional.empty();
			}).thenAnswer(call -> {
				newLookup.pause();
				return Optional.of(TARGET);
			}).thenReturn(Optional.of(TARGET)); // An extra query would still return the right URL.

			var beforeInsert = read(threads, code.value());
			oldLookup.awaitStart();
			service.create(new CreateShortLinkRequest(TARGET.toString()), OWNER);

			var afterInsert = read(threads, code.value());
			newLookup.assertFreshLookupStarted(afterInsert);
			oldLookup.release();
			// Waiting for A's task also waits for its finally block.
			assertThatThrownBy(beforeInsert::result).hasCauseInstanceOf(ShortLinkService.LinkNotFoundException.class);
			assertNextReaderSharesLookup(threads, code, newLookup, afterInsert);
		}
	}

	private void assertNextReaderSharesLookup(Thread.Builder threads, ShortCode code, PausedLookup newLookup, Read afterInsert)
			throws Exception {
		var sharedRead = read(threads, code.value());
		await().atMost(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS).until(sharedRead::joinedOrFinished);
		boolean finishedBeforeRelease = sharedRead.task.isDone();
		newLookup.release();

		assertThat(afterInsert.result()).isEqualTo(TARGET);
		assertThat(sharedRead.result()).isEqualTo(TARGET);
		verify(repository, times(2).description("A and B read once each, C shares B")).findTargetByCode(code);
		assertThat(meters.counter("shortlink.lookup.shared").count()).isOne();
		assertThat(finishedBeforeRelease).as("C must wait for B's result").isFalse();
	}

	@ParameterizedTest
	@ValueSource(booleans = {false, true})
	void concurrentReadsShareOneQueryAndAlwaysReleaseIt(boolean fail) throws Exception {
		var lookup = new PausedLookup();
		var failure = new DataAccessResourceFailureException("connection lost");
		when(repository.findTargetByCode(new ShortCode("Same0001"))).thenAnswer(call -> {
			lookup.pause();
			if (fail) throw failure;
			return Optional.of(TARGET);
		}).thenReturn(Optional.empty());
		when(repository.findTargetByCode(new ShortCode("Diff0001"))).thenReturn(Optional.of(TARGET));

		try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
			var first = workers.submit(() -> service.resolve("Same0001"));
			Read other;
			try {
				lookup.awaitStart();
				other = read(Thread.ofPlatform().daemon(), "Same0001");
				await().atMost(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS).until(other::joinedOrFinished);
				verify(repository).findTargetByCode(new ShortCode("Same0001"));
				assertThat(workers.submit(() -> service.resolve("Diff0001")).get(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isEqualTo(TARGET);
			} finally {
				lookup.release();
			}
			if (fail) {
				assertThatThrownBy(() -> first.get(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).hasCause(failure);
				assertThatThrownBy(other::result).hasCause(failure);
			} else {
				assertThat(first.get(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isEqualTo(TARGET);
				assertThat(other.result()).isEqualTo(TARGET);
			}
		}
		assertThatThrownBy(() -> service.resolve("Same0001")).isInstanceOf(ShortLinkService.LinkNotFoundException.class);
		verify(repository, times(2)).findTargetByCode(new ShortCode("Same0001"));
	}

	private void prepareSuccessfulInsert(ShortCode code) {
		var created = new ShortLink(code, TARGET, Instant.EPOCH, null, LinkTitle.UNTITLED);
		when(generator.generate()).thenReturn(code);
		when(repository.insertIfCodeAvailable(code, DRAFT)).thenReturn(Optional.of(created));
	}

	private Read read(Thread.Builder threads, String code) {
		var task = new FutureTask<>(() -> service.resolve(code));
		return new Read(threads.start(task), task);
	}

	// Keep the repository call pending until the test has observed the other readers.
	private static final class PausedLookup implements AutoCloseable {
		private final CountDownLatch started = new CountDownLatch(1);
		private final CountDownLatch released = new CountDownLatch(1);

		void pause() throws InterruptedException {
			started.countDown();
			assertThat(released.await(RELEASE_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
		}

		void awaitStart() throws InterruptedException {
			assertThat(started.await(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
		}

		void assertFreshLookupStarted(Read afterInsert) {
			await().atMost(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
					.until(() -> started.getCount() == 0 || afterInsert.joinedOrFinished());
			assertThat(started.getCount()).as("B must start a fresh lookup after insert").isZero();
		}

		void release() {
			released.countDown();
		}

		@Override
		public void close() {
			release();
		}
	}

	private record Read(Thread thread, FutureTask<URI> task) {
		boolean joinedOrFinished() {
			// A thread can also be waiting inside the repository or Mockito.
			return task.isDone() || Arrays.stream(thread.getStackTrace()).anyMatch(frame ->
					frame.getClassName().equals(CompletableFuture.class.getName()) && frame.getMethodName().equals("join"));
		}

		URI result() throws Exception {
			return task.get(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS);
		}
	}
}
