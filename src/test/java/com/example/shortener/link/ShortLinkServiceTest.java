package com.example.shortener.link;

import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.dao.DataAccessResourceFailureException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class ShortLinkServiceTest {
	private static final String ONE_MINUTE_OVER_ONE_YEAR = (Duration.ofDays(365).toMinutes() + 1) + "m";
	private static final URI TARGET = URI.create("https://example.org/path");
	private static final UUID OWNER = UUID.randomUUID();
	private static final LinkDraft DRAFT = new LinkDraft(TARGET, LinkLifetime.NEVER, LinkTitle.UNTITLED, OWNER);
	private static final ShortCode TAKEN = new ShortCode("Taken001");
	private static final ShortCode FREE = new ShortCode("Free0002");
	private final ShortCodeGenerator generator = mock(ShortCodeGenerator.class);
	private final ShortLinkRepository repository = mock(ShortLinkRepository.class);
	private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
	private final ShortLinkService service = new ShortLinkService(new TargetUrlValidator(), generator, repository, meters);

	@Test
	void snapshotPreservesTheOriginalRows() {
		var link = new ShortLink(FREE, TARGET, Instant.EPOCH, null, LinkTitle.UNTITLED);
		var rows = new ArrayList<>(List.of(link));
		var snapshot = new LinkSnapshot(rows, Instant.EPOCH);
		rows.clear();
		assertThat(snapshot.links()).containsExactly(link);
		assertThatThrownBy(() -> snapshot.links().clear()).isInstanceOf(UnsupportedOperationException.class);
	}

	@Test
	void normalizesTitlesAndCountsUnicodeCodePoints() {
		assertThat(new LinkTitle("  Mu\u0308nchen\u00a0  2026 ")).isEqualTo(new LinkTitle("München 2026"));
		assertThat(new LinkTitle("   ")).isEqualTo(LinkTitle.UNTITLED);
		assertThat(new LinkTitle("🌱".repeat(80)).value()).isEqualTo("🌱".repeat(80));
		for (String bad : new String[]{"🌱".repeat(81), "a\nb", "a\u0000b", "\u202Ehidden", "\uD800"}) {
			assertThatThrownBy(() -> service.create(new CreateShortLinkRequest(TARGET.toString(), null, bad), OWNER)).isInstanceOf(LinkTitle.Invalid.class);
		}
		verifyNoInteractions(generator, repository);
	}

	static List<String> invalidDurations() {
		return List.of("0m", "-1h", "1.5d", "366d", ONE_MINUTE_OVER_ONE_YEAR, "999999999h", "1month", "");
	}

	@ParameterizedTest
	@MethodSource("invalidDurations")
	void refusesInvalidLifetimeBeforeInserting(String duration) {
		assertThatThrownBy(() -> service.create(new CreateShortLinkRequest(TARGET.toString(), duration, null), OWNER))
				.isInstanceOf(LinkLifetime.Invalid.class);
		verifyNoInteractions(generator, repository);
	}

	@Test
	void draftRequiresAnOwnerEvenWithoutATitle() {
		assertThatThrownBy(() -> new LinkDraft(TARGET, LinkLifetime.NEVER, LinkTitle.UNTITLED, null))
				.isInstanceOf(NullPointerException.class);
	}

	@Test
	void preservesTitleLifetimeAndOwnerAcrossRetries() {
		var request = new CreateShortLinkRequest(TARGET.toString(), "2h", "  Course   notes ");
		var draft = new LinkDraft(TARGET, new LinkLifetime(120), new LinkTitle("Course notes"), OWNER);
		var saved = new ShortLink(FREE, TARGET, Instant.EPOCH, Instant.EPOCH.plusSeconds(7200), draft.title());
		when(generator.generate()).thenReturn(TAKEN, saved.code());
		when(repository.insertIfCodeAvailable(TAKEN, draft)).thenReturn(Optional.empty());
		when(repository.insertIfCodeAvailable(saved.code(), draft)).thenReturn(Optional.of(saved));

		assertThat(service.create(request, OWNER)).isEqualTo(saved);
		verify(repository).insertIfCodeAvailable(TAKEN, draft);
		verify(repository).insertIfCodeAvailable(saved.code(), draft);
	}

	@Test
	void aTakenAliasNeverFallsBackToRandomOrInflatesGeneratedCollisions() {
		var request = new CreateShortLinkRequest(TARGET.toString(), null, null, "course_recommendation");
		var requestedCode = new ShortCode(request.customCode());
		when(repository.insertIfCodeAvailable(requestedCode, DRAFT)).thenReturn(Optional.empty());
		assertThatThrownBy(() -> service.create(request, OWNER)).isInstanceOf(ShortCode.Taken.class);
		verify(repository).insertIfCodeAvailable(requestedCode, DRAFT);
		verifyNoInteractions(generator);
		assertThat(meters.counter("shortlink.code.collisions").count()).isZero();
	}

	@Test
	void retriesWithAFreshCodeAndReturnsTheDatabaseTimestamp() {
		Instant createdAt = Instant.parse("2026-01-01T12:00:00Z");
		when(generator.generate()).thenReturn(TAKEN, FREE);
		when(repository.insertIfCodeAvailable(TAKEN, DRAFT)).thenReturn(Optional.empty());
		when(repository.insertIfCodeAvailable(FREE, DRAFT)).thenReturn(Optional.of(new ShortLink(FREE, TARGET, createdAt, null, LinkTitle.UNTITLED)));

		assertThat(service.create(new CreateShortLinkRequest(TARGET.toString()), OWNER)).isEqualTo(new ShortLink(FREE, TARGET, createdAt, null, LinkTitle.UNTITLED));
		verify(repository).insertIfCodeAvailable(TAKEN, DRAFT);
		verify(generator, times(2)).generate();
		assertThat(meters.counter("shortlink.code.collisions").count()).isOne();
	}

	@Test
	void stopsAfterFiveConflicts() {
		when(generator.generate()).thenReturn(TAKEN);
		when(repository.insertIfCodeAvailable(TAKEN, DRAFT)).thenReturn(Optional.empty());

		assertThatThrownBy(() -> service.create(new CreateShortLinkRequest(TARGET.toString()), OWNER))
				.isInstanceOf(ShortLinkService.CodeGenerationException.class);
		verify(repository, times(5).description("Collision retry budget")).insertIfCodeAvailable(TAKEN, DRAFT);
	}

	@Test
	void doesNotRetryDatabaseFailuresAsCollisions() {
		var code = new ShortCode("Code0001");
		var error = new DataAccessResourceFailureException("connection lost");
		when(generator.generate()).thenReturn(code);
		when(repository.insertIfCodeAvailable(code, DRAFT)).thenThrow(error);

		assertThatThrownBy(() -> service.create(new CreateShortLinkRequest(TARGET.toString()), OWNER)).isSameAs(error);
		verify(repository).insertIfCodeAvailable(code, DRAFT);
	}

	@ParameterizedTest
	@ValueSource(strings = {"", "Invalid!", "part/path", "a ", "_course", "💡"})
	void reportsInvalidAliasesButTreatsInvalidReferencesAsMissing(String code) {
		assertThatThrownBy(() -> service.checkCodeAvailability(code)).isInstanceOf(ShortCode.Invalid.class);
		assertThatThrownBy(() -> service.resolve(code)).isInstanceOf(ShortLinkService.LinkNotFoundException.class);
		assertThatThrownBy(() -> service.updateTitle(OWNER, code, "Title"))
				.isInstanceOf(ShortLinkService.LinkNotFoundException.class);
		verifyNoInteractions(generator, repository);
	}

}
