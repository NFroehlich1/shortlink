package com.example.shortener.link;

import java.net.URI;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;

import io.micrometer.core.instrument.Counter;

/** Only overlapping reads share a query. No target or miss is cached after it finishes. */
final class RedirectLookups {
	private final ConcurrentHashMap<ShortCode, CompletableFuture<Optional<URI>>> inFlight = new ConcurrentHashMap<>();
	private final Function<ShortCode, Optional<URI>> findTarget;
	private final Counter sharedLookups;

	RedirectLookups(Function<ShortCode, Optional<URI>> findTarget, Counter sharedLookups) {
		this.findTarget = findTarget;
		this.sharedLookups = sharedLookups;
	}

	Optional<URI> lookup(ShortCode code) {
		var pending = new CompletableFuture<Optional<URI>>();
		var existingLookup = inFlight.putIfAbsent(code, pending);
		if (existingLookup != null) return awaitSharedResult(existingLookup);

		try {
			var target = findTarget.apply(code);
			pending.complete(target);
			return target;
		} catch (RuntimeException | Error error) {
			pending.completeExceptionally(error);
			throw error;
		} finally {
			// A concurrent write may have detached this read and a newer one may already be running.
			inFlight.remove(code, pending);
		}
	}

	private Optional<URI> awaitSharedResult(CompletableFuture<Optional<URI>> existingLookup) {
		sharedLookups.increment();
		try {
			return existingLookup.join();
		} catch (CompletionException error) {
			if (error.getCause() instanceof RuntimeException cause) throw cause;
			throw error;
		}
	}

	void invalidate(ShortCode code) {
		inFlight.remove(code);
	}
}
