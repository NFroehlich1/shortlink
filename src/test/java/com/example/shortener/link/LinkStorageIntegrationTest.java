package com.example.shortener.link;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.annotation.DirtiesContext;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class LinkStorageIntegrationTest extends LinkApiTestSupport {
	private static final int START_TIMEOUT_SECONDS = 10;
	private static final int RESULT_TIMEOUT_SECONDS = 15;

	@Autowired ShortLinkRepository repository;
	@Autowired JdbcClient jdbc;

	@Test
	void databaseAndApplicationAgreeOnAliasBoundaries() {
		for (String code : List.of("x", "0", "A_b-9", "a" + "_".repeat(62) + "B")) {
			assertThat(new ShortCode(code).value()).isEqualTo(code);
			assertThat(jdbc.sql("INSERT INTO short_links (owner_id, code, target_url) VALUES (?, ?, 'https://example.org/valid')")
					.param(ownerId).param(code).update()).isOne();
		}
		for (String code : List.of("", "_", "-abc", "abc_", "A B", "a/b", "a\nb", "münchen", "a".repeat(65))) {
			assertThatThrownBy(() -> new ShortCode(code)).isInstanceOf(ShortCode.Invalid.class);
			assertThatThrownBy(() -> jdbc.sql("INSERT INTO short_links (owner_id, code, target_url) VALUES (?, ?, 'https://example.org/bad')")
					.param(ownerId).param(code).update()).isInstanceOf(DataIntegrityViolationException.class);
		}
	}

	@Test
	void databaseEnforcesCodeFormatAndCaseSensitivity() {
		URI target = URI.create("https://example.com/");
		assertThat(repository.insertIfCodeAvailable(new ShortCode("Case0001"), draftForOwner(target))).isPresent();
		var otherDestination = draftForOwner(target.resolve("lower"));
		assertThat(repository.insertIfCodeAvailable(new ShortCode("case0001"), otherDestination)).isPresent();
		assertThat(repository.findRecentLinks(UUID.randomUUID(), LinkStatusFilter.ALL, null, 20).links()).isEmpty();
		assertThatThrownBy(() -> jdbc.sql("INSERT INTO short_links (owner_id, code, target_url) VALUES (?, ?, ?)")
				.param(ownerId).param("Case0001 ").param(target.resolve("invalid").toString()).update())
				.isInstanceOf(DataIntegrityViolationException.class);
		assertThatThrownBy(() -> repository.insertIfCodeAvailable(new ShortCode("Case0002"), draftForOwner(URI.create(""))))
				.isInstanceOf(DataIntegrityViolationException.class);
	}

	@Test
	void competingRenewalsAndCreationsActivateOnlyOneCode(@Autowired ShortLinkService service) throws Exception {
		int expiredLinks = 4;
		String target = "https://example.org/competing";
		jdbc.sql("""
				INSERT INTO short_links (owner_id, code, target_url, expires_at)
				SELECT ?, 'old-' || n, ?, now() FROM generate_series(1, ?) n
				""").param(ownerId).param(target).param(expiredLinks).update();
		int newLinks = 4;
		var outcomes = runConcurrently(expiredLinks + newLinks, writer -> {
			boolean renewing = writer <= expiredLinks;
			String code = renewing ? "old-" + writer : "new-" + writer;
			return renewOrCreate(service, target, code, renewing);
		});
		String active = jdbc.sql("""
				SELECT code FROM short_links WHERE target_url = ?
				AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > statement_timestamp())
				""").param(target).query(String.class).single();
		assertThat(outcomes).containsOnlyOnce(active).containsOnly(active, "duplicate:" + active);
	}

	private String renewOrCreate(ShortLinkService service, String target, String code, boolean renewing) {
		try {
			if (renewing) return service.updateExpiry(ownerId, code, "1h").code().value();
			var request = new CreateShortLinkRequest(target, null, null, code);
			return service.create(request, ownerId).code().value();
		} catch (ShortLink.DuplicateTarget duplicate) {
			return "duplicate:" + duplicate.code.value();
		}
	}

	@Test
	@DirtiesContext
	void simultaneousSubmissionsReturnOneAndTheSameShortUrl() throws Exception {
		String target = "https://example.org/parallel";
		String body = json.writeValueAsString(new CreateShortLinkRequest(target));
		int requestCount = 8;
		var responses = runConcurrently(requestCount, writer -> api.createLink(body));
		assertThat(responses).filteredOn(r -> r.statusCode() == 201).hasSize(1);
		assertThat(responses).filteredOn(r -> r.statusCode() == 409).hasSize(requestCount - 1);
		String code = jdbc.sql("SELECT code FROM short_links WHERE target_url = ?").param(target).query(String.class).single();
		for (var response : responses) {
			var data = json.readTree(response.body());
			assertThat(data.get("shortUrl").asString()).isEqualTo("https://short.example/r/" + code);
			if (response.statusCode() == 409) assertThat(data.get("errorCode").asString()).isEqualTo("DUPLICATE_URL");
		}
	}

	@Test
	void onlyOneConcurrentWriterCanClaimATitle() throws Exception {
		int competingWriters = 8;
		var accepted = runConcurrently(competingWriters, this::tryClaimTitle);
		assertThat(accepted).containsOnlyOnce(true);
	}

	private boolean tryClaimTitle(int writerNumber) {
		try {
			URI target = URI.create("https://example.org/" + writerNumber);
			String title = writerNumber % 2 == 0 ? "New launch" : "NEW LAUNCH";
			var draft = new LinkDraft(target, LinkLifetime.NEVER, new LinkTitle(title), ownerId);
			return repository.insertIfCodeAvailable(new ShortCode("Title00" + writerNumber), draft).isPresent();
		} catch (LinkTitle.Duplicate expected) {
			return false;
		}
	}

	@Test
	void onlyOneConcurrentInsertWinsAndItsTargetIsPreserved() throws Exception {
		String code = "Same_course-1";
		int competingWriters = 100;
		var attempts = runConcurrently(competingWriters, writer -> {
			URI target = URI.create("https://example.com/" + writer);
			return repository.insertIfCodeAvailable(new ShortCode(code), draftForOwner(target));
		});
		List<URI> winners = new ArrayList<>();
		for (var attempt : attempts) attempt.map(ShortLink::targetUrl).ifPresent(winners::add);
		assertThat(winners).hasSize(1);
		assertThat(repository.findTargetByCode(new ShortCode(code))).contains(winners.getFirst());
		assertThat(api.get("/r/" + code).headers().firstValue("Location")).contains(winners.getFirst().toString());
	}

	@FunctionalInterface
	private interface Writer<T> {
		T write(int writerNumber) throws Exception;
	}

	// Number writers from one and hold them at the barrier until all are ready to write.
	private static <T> List<T> runConcurrently(int count, Writer<T> writer) throws Exception {
		var start = new CyclicBarrier(count);
		var attempts = new ArrayList<Future<T>>();
		try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
			for (int index = 1; index <= count; index++) {
				int writerNumber = index;
				attempts.add(workers.submit(() -> {
					start.await(START_TIMEOUT_SECONDS, TimeUnit.SECONDS);
					return writer.write(writerNumber);
				}));
			}
			var results = new ArrayList<T>();
			for (var attempt : attempts) results.add(attempt.get(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS));
			return results;
		}
	}

	private LinkDraft draftForOwner(URI target) {
		return new LinkDraft(target, LinkLifetime.NEVER, LinkTitle.UNTITLED, ownerId);
	}
}
