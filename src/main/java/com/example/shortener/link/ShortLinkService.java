package com.example.shortener.link;

import java.net.URI;
import java.util.EnumMap;
import java.util.List;
import java.util.UUID;

import com.example.shortener.config.MetricNames;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.stereotype.Service;

@Service
public class ShortLinkService {

	private static final String LIST_TIMER = "shortlink.list";
	private static final int MAX_GENERATION_ATTEMPTS = 5;

	private final TargetUrlValidator targetUrlValidator;
	private final ShortCodeGenerator codeGenerator;
	private final ShortLinkRepository repository;
	private final EnumMap<LinkStatusFilter, Timer> listTimers = new EnumMap<>(LinkStatusFilter.class);
	private final Counter codeCollisions;
	private final RedirectLookups redirectLookups;

	ShortLinkService(TargetUrlValidator targetUrlValidator, ShortCodeGenerator codeGenerator,
			ShortLinkRepository repository, MeterRegistry meters) {
		this.targetUrlValidator = targetUrlValidator;
		this.codeGenerator = codeGenerator;
		this.repository = repository;
		for (var filter : LinkStatusFilter.values()) {
			listTimers.put(filter, meters.timer(LIST_TIMER, "filter", filter.parameter()));
		}
		codeCollisions = meters.counter(MetricNames.CODE_COLLISIONS);
		redirectLookups = new RedirectLookups(repository::findTargetByCode, meters.counter(MetricNames.SHARED_LOOKUPS));
	}

	/** Stores a new link. A duplicate target takes precedence over a taken code. */
	ShortLink create(CreateShortLinkRequest request, UUID owner) {
		LinkDraft draft = prepareDraft(request, owner);
		String customCode = request.customCode();
		ShortLink created;
		if (customCode == null) {
			created = createWithGeneratedCode(draft);
		} else {
			created = createWithCustomCode(draft, new ShortCode(customCode));
		}

		// A lookup started before the insert may still be returning an empty result.
		redirectLookups.invalidate(created.code());
		return created;
	}

	private LinkDraft prepareDraft(CreateShortLinkRequest request, UUID owner) {
		URI targetUrl = targetUrlValidator.validate(request.targetUrl());
		LinkTitle title = LinkTitle.fromNullable(request.title());
		String duration = request.validFor();
		LinkLifetime lifetime = duration == null ? LinkLifetime.NEVER : LinkLifetime.parse(duration);
		return new LinkDraft(targetUrl, lifetime, title, owner);
	}

	private ShortLink createWithGeneratedCode(LinkDraft draft) {
		for (int attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt++) {
			ShortCode code = codeGenerator.generate();
			// Only a code conflict returns an empty result. Database failures propagate.
			var inserted = repository.insertIfCodeAvailable(code, draft);
			if (inserted.isPresent()) return inserted.get();
			codeCollisions.increment();
		}
		throw new CodeGenerationException();
	}

	private ShortLink createWithCustomCode(LinkDraft draft, ShortCode customCode) {
		var inserted = repository.insertIfCodeAvailable(customCode, draft);
		if (inserted.isPresent()) return inserted.get();

		// Only the signed-in owner can learn about an expired code for this exact destination.
		var expiredAt = repository.findPastExpiry(draft.owner(), customCode, draft.encodedTarget());
		throw new ShortCode.Taken(expiredAt.orElse(null));
	}

	public URI resolve(String rawCode) {
		ShortCode code = parseCodeForLookup(rawCode);
		return redirectLookups.lookup(code).orElseThrow(LinkNotFoundException::new);
	}

	void checkCodeAvailability(String customCode) {
		ShortCode code = new ShortCode(customCode);
		if (repository.isCodeTaken(code)) throw new ShortCode.Taken();
	}

	void checkTitleAvailability(UUID owner, String rawTitle, String excludeCode) {
		ShortCode excludedCode = excludeCode == null ? null : parseCodeForLookup(excludeCode);
		LinkTitle title = new LinkTitle(rawTitle);
		if (!title.isEmpty() && repository.isTitleTaken(owner, title, excludedCode)) {
			throw new LinkTitle.Duplicate();
		}
	}

	ShortLink updateTitle(UUID owner, String rawCode, String rawTitle) {
		ShortCode code = parseCodeForLookup(rawCode);
		LinkTitle title = new LinkTitle(rawTitle);
		return repository.updateTitle(owner, code, title).orElseThrow(LinkNotFoundException::new);
	}

	ShortLink updateExpiry(UUID owner, String rawCode, String validFor) {
		ShortCode code = parseCodeForLookup(rawCode);
		LinkLifetime lifetime = LinkLifetime.parse(validFor);
		var updated = repository.updateExpiry(owner, code, lifetime).orElseThrow(LinkNotFoundException::new);
		redirectLookups.invalidate(code);
		return updated;
	}

	void delete(UUID owner, String rawCode) {
		ShortCode code = parseCodeForLookup(rawCode);
		if (!repository.delete(owner, code)) throw new LinkNotFoundException();
		redirectLookups.invalidate(code);
	}

	ShortCode requireActiveCode(UUID owner, String rawCode) {
		ShortCode code = parseCodeForLookup(rawCode);
		if (!repository.isActive(owner, code)) throw new LinkNotFoundException();
		return code;
	}

	List<ShortLink> listRecentLinks(UUID owner, LinkStatusFilter filter, String before, int limit) {
		ShortCode cursor = before.isEmpty() ? null : parseCodeForLookup(before);
		return listTimers.get(filter).record(() -> repository.findRecentLinks(owner, filter, cursor, limit));
	}

	// Invalid references must look like missing links. Alias creation reports syntax errors instead.
	private static ShortCode parseCodeForLookup(String rawCode) {
		try {
			return new ShortCode(rawCode);
		} catch (ShortCode.Invalid invalid) {
			throw new LinkNotFoundException();
		}
	}

	static final class LinkNotFoundException extends RuntimeException {}
	static final class CodeGenerationException extends RuntimeException {}
}
