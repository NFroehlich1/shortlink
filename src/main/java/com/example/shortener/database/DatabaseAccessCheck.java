package com.example.shortener.database;

import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import java.util.stream.Collectors;

import jakarta.annotation.PostConstruct;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.stereotype.Component;

import com.example.shortener.database.DatabaseAccessRepository.ColumnAccess;

@Component
@DependsOnDatabaseInitialization
class DatabaseAccessCheck {
	private final DatabaseAccessRepository database;

	DatabaseAccessCheck(DatabaseAccessRepository database) {
		this.database = database;
	}

	// Run once, after Flyway, using the same connection pool as the web application.
	@PostConstruct
	void verifyApplicationAccess() {
		verifyLogin();

		var links = inspectTable("public.short_links");
		links.expectReadable("code", "target_url", "created_at", "owner_id", "expires_at",
				"deleted_at", "title");
		links.expectInsertable("code", "target_url", "expires_at", "title", "owner_id");
		links.expectUpdatable("title", "expires_at", "deleted_at");

		var users = inspectTable("public.users");
		users.expectReadable("id", "google_sub", "role");
		users.expectInsertable("google_sub", "email", "last_login_at");
		users.expectUpdatable("email", "last_login_at");

		var migrationHistory = inspectTable("public.flyway_schema_history");
		migrationHistory.expectReadable();
		migrationHistory.expectInsertable();
		migrationHistory.expectUpdatable();
	}

	private void verifyLogin() {
		var login = database.currentLogin();
		if (!login.name().equals("shortener_app")) {
			throw new IllegalStateException("Expected shortener_app for JDBC, found " + login.name());
		}
		if (login.hasAdminRights()) {
			throw new IllegalStateException("Remove administrative rights from shortener_app.");
		}
		// A role membership can itself grant CREATE. Report the source of the privilege first.
		if (login.hasMemberships()) {
			throw new IllegalStateException("Remove unexpected role memberships from shortener_app.");
		}
		if (login.canCreateObjects()) {
			throw new IllegalStateException("Check CREATE privileges on the database and public schema for shortener_app.");
		}
	}

	private TablePermissions inspectTable(String table) {
		var access = database.tableAccess(table);
		if (!access.visibleByName()) {
			throw new IllegalStateException("Check the application search path. SQL must resolve to " + table);
		}
		if (!access.owner().equals("shortener_migrator")) {
			throw new IllegalStateException("Expected shortener_migrator to own " + table);
		}
		if (access.canManageTable() || access.canGrantAccess()) {
			throw new IllegalStateException("Unexpected administrative privileges on " + table);
		}
		return new TablePermissions(table, database.columnAccess(table));
	}

	private record TablePermissions(String table, List<ColumnAccess> columns) {
		void expectReadable(String... names) {
			verify("SELECT", ColumnAccess::canRead, Set.of(names));
		}

		void expectInsertable(String... names) {
			verify("INSERT", ColumnAccess::canInsert, Set.of(names));
		}

		void expectUpdatable(String... names) {
			verify("UPDATE", ColumnAccess::canUpdate, Set.of(names));
		}

		private void verify(String permission, Predicate<ColumnAccess> allowed, Set<String> expected) {
			var actual = columns.stream().filter(allowed).map(ColumnAccess::name).collect(Collectors.toSet());
			if (!expected.equals(actual)) {
				String message = "Check %s on %s for shortener_app. Expected columns %s, found %s"
						.formatted(permission, table, expected, actual);
				throw new IllegalStateException(message);
			}
		}
	}
}
