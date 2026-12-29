package com.example.shortener.link;

import java.net.URI;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Optional;
import java.util.UUID;

import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Repository
class ShortLinkRepository {

	private static final String ACTIVE_LINK =
			"deleted_at IS NULL AND (expires_at IS NULL OR expires_at > statement_timestamp())";

	private final JdbcClient jdbc;

	ShortLinkRepository(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	/**
	 * A visible active target wins even if the requested code is taken.
	 * Only a code collision returns an empty result, so generated codes can be retried.
	 * @throws ShortLink.DuplicateTarget if this creator can reuse an existing link
	 */
	@Transactional(isolation = Isolation.READ_COMMITTED)
	public Optional<ShortLink> insertIfCodeAvailable(ShortCode code, LinkDraft draft) {
		UUID owner = draft.owner();
		String target = draft.encodedTarget();
		lockTargetForWrite(owner, target);
		rejectDuplicateTarget(owner, target);

		var insert = jdbc.sql("""
				INSERT INTO short_links (code, target_url, expires_at, title, owner_id)
				VALUES (:code, :targetUrl, CURRENT_TIMESTAMP + NULLIF(:minutes, 0) * INTERVAL '1 minute', :title, :owner)
				ON CONFLICT (code) DO NOTHING
				RETURNING code, target_url, created_at, expires_at, title
				""")
				.param("code", code.value())
				.param("targetUrl", target)
				.param("owner", owner)
				.param("minutes", draft.lifetime().minutes())
				.param("title", draft.title().valueOrNull());
		return writeLink(insert);
	}

	// Both writers take the lock in a separate statement so the next READ COMMITTED
	// snapshot includes any creation or renewal that finished while we waited.
	private void lockTargetForWrite(UUID owner, String target) {
		jdbc.sql("SELECT pg_advisory_xact_lock(hashtextextended(:owner || :target, 0))")
				.param("owner", owner.toString()).param("target", target).query().singleRow();
	}

	private void rejectDuplicateTarget(UUID owner, String target) {
		var duplicate = jdbc.sql("""
				SELECT code, expires_at FROM short_links
				WHERE owner_id = :owner AND target_url = :target AND %s
				ORDER BY created_at DESC, code DESC LIMIT 1
				""".formatted(ACTIVE_LINK))
				.param("owner", owner)
				.param("target", target)
				.query((row, rowNumber) -> {
					var existingCode = new ShortCode(row.getString("code"));
					return new ShortLink.DuplicateTarget(existingCode, readExpiry(row));
				}).optional();
		if (duplicate.isPresent()) throw duplicate.get();
	}

	Optional<Instant> findPastExpiry(UUID owner, ShortCode code, String target) {
		return jdbc.sql("""
				SELECT expires_at FROM short_links
				WHERE owner_id = :owner AND code = :code AND target_url = :target
				  AND deleted_at IS NULL AND expires_at <= statement_timestamp()
				""").param("owner", owner).param("code", code.value()).param("target", target)
				.query(OffsetDateTime.class).optional().map(OffsetDateTime::toInstant);
	}

	boolean isCodeTaken(ShortCode code) {
		// Expired and deleted codes stay reserved for previously shared links and QR codes.
		return jdbc.sql("SELECT EXISTS (SELECT FROM short_links WHERE code = :code)")
				.param("code", code.value()).query(Boolean.class).single();
	}

	boolean isTitleTaken(UUID owner, LinkTitle title, ShortCode excludeCode) {
		return jdbc.sql("""
				SELECT EXISTS (SELECT FROM short_links
				    WHERE owner_id = :owner AND lower(title) = lower(:title) AND code IS DISTINCT FROM :exclude)
				""").param("owner", owner).param("title", title.value())
				.param("exclude", excludeCode == null ? null : excludeCode.value())
				.query(Boolean.class).single();
	}

	Optional<ShortLink> updateTitle(UUID owner, ShortCode code, LinkTitle title) {
		var update = jdbc.sql("""
				UPDATE short_links SET title = :title
				WHERE owner_id = :owner AND code = :code AND deleted_at IS NULL
				RETURNING code, target_url, created_at, expires_at, title
				""").param("owner", owner).param("code", code.value()).param("title", title.valueOrNull());
		return writeLink(update);
	}

	private static Optional<ShortLink> writeLink(JdbcClient.StatementSpec statement) {
		try {
			return statement.query(ShortLinkRepository::mapShortLink).optional();
		} catch (DuplicateKeyException conflict) {
			// Code collisions are handled by ON CONFLICT (code). Only a title can conflict here.
			throw new LinkTitle.Duplicate();
		}
	}

	public Optional<URI> findTargetByCode(ShortCode code) {
		return jdbc.sql("SELECT target_url FROM short_links WHERE code = :code AND " + ACTIVE_LINK)
				.param("code", code.value())
				.query(String.class)
				.optional()
				.map(URI::create);
	}

	@Transactional(isolation = Isolation.READ_COMMITTED)
	public Optional<ShortLink> updateExpiry(UUID owner, ShortCode code, LinkLifetime lifetime) {
		String target = findOwnedTarget(owner, code).orElse(null);
		if (target == null) return Optional.empty();

		// Destinations are immutable. Only read the deadline after acquiring the lock.
		lockTargetForWrite(owner, target);
		// Active legacy duplicates may still be edited. Only renewals need a free destination.
		boolean isReactivation = findPastExpiry(owner, code, target).isPresent();
		if (isReactivation) rejectDuplicateTarget(owner, target);
		return saveExpiry(owner, code, lifetime);
	}

	private Optional<String> findOwnedTarget(UUID owner, ShortCode code) {
		return jdbc.sql("""
				SELECT target_url FROM short_links
				WHERE owner_id = :owner AND code = :code AND deleted_at IS NULL
				""").param("owner", owner).param("code", code.value()).query(String.class).optional();
	}

	private Optional<ShortLink> saveExpiry(UUID owner, ShortCode code, LinkLifetime lifetime) {
		return jdbc.sql("""
				UPDATE short_links SET expires_at = statement_timestamp() + NULLIF(:minutes, 0) * INTERVAL '1 minute'
				WHERE owner_id = :owner AND code = :code AND deleted_at IS NULL
				RETURNING code, target_url, created_at, expires_at, title
				""").param("owner", owner).param("code", code.value()).param("minutes", lifetime.minutes())
				.query(ShortLinkRepository::mapShortLink).optional();
	}

	// The clear_deleted_link trigger removes the target and private title but keeps the code reserved.
	boolean delete(UUID owner, ShortCode code) {
		return jdbc.sql("""
				UPDATE short_links SET deleted_at = statement_timestamp()
				WHERE owner_id = :owner AND code = :code AND deleted_at IS NULL
				""").param("owner", owner).param("code", code.value()).update() == 1;
	}

	boolean isActive(UUID owner, ShortCode code) {
		return jdbc.sql("""
				SELECT EXISTS (SELECT FROM short_links WHERE owner_id = :owner AND code = :code AND %s)
				""".formatted(ACTIVE_LINK)).param("owner", owner).param("code", code.value()).query(Boolean.class).single();
	}

	LinkSnapshot findRecentLinks(UUID owner, LinkStatusFilter filter, ShortCode before, int limit) {
		return jdbc.sql("""
				SELECT * FROM (SELECT statement_timestamp() AS checked_at) clock
				LEFT JOIN (
				    SELECT code, target_url, created_at, expires_at, title FROM short_links
				    WHERE owner_id = :owner AND %s AND (:before = '' OR (created_at, code) < (
				        SELECT created_at, code FROM short_links WHERE code = :before AND owner_id = :owner
				    ))
				    ORDER BY created_at DESC, code DESC LIMIT :limit
				) page ON true
				ORDER BY created_at DESC, code DESC
				""".formatted(statusCondition(filter)))
				.param("owner", owner).param("before", before == null ? "" : before.value()).param("limit", limit)
				.param("windowHours", LinkStatusFilter.EXPIRING_SOON_WINDOW.toHours())
				.query(row -> {
					row.next(); // The clock row survives an empty page.
					var checkedAt = row.getTimestamp("checked_at").toInstant();
					var links = new ArrayList<ShortLink>();
					do {
						if (row.getString("code") != null) links.add(mapShortLink(row, 0));
					} while (row.next());
					return new LinkSnapshot(links, checkedAt);
				});
	}

	private static String statusCondition(LinkStatusFilter filter) {
		return switch (filter) {
			case ALL -> "deleted_at IS NULL";
			case ACTIVE -> ACTIVE_LINK;
			// Use elapsed hours so a daylight-saving transition cannot shift the upper bound.
			case EXPIRING_SOON -> "deleted_at IS NULL AND expires_at > statement_timestamp() "
					+ "AND expires_at <= statement_timestamp() + :windowHours * INTERVAL '1 hour'";
			case EXPIRED -> "deleted_at IS NULL AND expires_at <= statement_timestamp()";
		};
	}

	private static ShortLink mapShortLink(ResultSet row, int rowNumber) throws SQLException {
		var code = new ShortCode(row.getString("code"));
		URI target = URI.create(row.getString("target_url"));
		Instant createdAt = row.getObject("created_at", OffsetDateTime.class).toInstant();
		var title = LinkTitle.fromNullable(row.getString("title"));
		return new ShortLink(code, target, createdAt, readExpiry(row), title);
	}

	private static Instant readExpiry(ResultSet row) throws SQLException {
		OffsetDateTime expiresAt = row.getObject("expires_at", OffsetDateTime.class);
		return expiresAt == null ? null : expiresAt.toInstant();
	}
}
