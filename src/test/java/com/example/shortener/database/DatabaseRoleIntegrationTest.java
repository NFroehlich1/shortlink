package com.example.shortener.database;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.sql.SQLException;
import java.time.Duration;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.CoreErrorCode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

import com.example.shortener.IntegrationTestSupport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;

@SpringBootTest
class DatabaseRoleIntegrationTest extends IntegrationTestSupport {
	@Autowired TestPostgres postgres;
	@Autowired DatabaseAccessCheck accessCheck;
	@Autowired JdbcTemplate application;

	@Test
	void databaseContainerStartsAsPostgresWithoutSwitchingUsers() throws Exception {
		assertThat(postgres.operatingSystemUser()).isEqualTo("postgres");
	}

	@Test
	void upgradingTheOriginalDatabasePreservesExistingLinks() throws Exception {
		try (var original = TestDatabase.emptyDatabase()) {
			Flyway.configure().dataSource(original.adminDataSource())
					.target("1").load().migrate();
			try (var connection = original.connectAsAdmin(); var administrator = connection.createStatement()) {
				administrator.execute("INSERT INTO short_links (code, target_url) VALUES ('OldLink1', 'https://example.org')");
				administrator.execute(Files.readString(Path.of(TestDatabase.ROLE_SETUP)));
				administrator.execute(TestDatabase.SET_TEST_PASSWORDS);
			}
			TestDatabase.migrations(original).load().migrate();
			try (var connection = original.connectAsAdmin(); var administrator = connection.createStatement();
					var link = administrator.executeQuery("""
							SELECT target_url, google_sub FROM short_links
							JOIN users ON users.id = owner_id WHERE code = 'OldLink1'
							""")) {
				assertThat(link.next()).isTrue();
				assertThat(link.getString("target_url")).isEqualTo("https://example.org");
				assertThat(link.getString("google_sub")).isNull();
			}
		}
	}

	@Test
	void upgradingASignedInAdminPreservesTheAccountAndRequiresAnExplicitOwnerForNewLinks() throws Exception {
		try (var original = new TestDatabase().postgres()) {
			var migrations = TestDatabase.migrations(original);
			migrations.target("9").load().migrate();
			try (var connection = original.connectAsAdmin(); var sql = connection.createStatement()) {
				sql.execute("""
						UPDATE users SET google_sub = 'old-subject', email = 'old@example.org',
						    last_login_at = now(), role = 'ADMIN';
						INSERT INTO short_links (code, target_url, created_with_key)
						VALUES ('OldAdmin', 'https://example.org/admin', true)
						""");
				migrations.target("latest").load().migrate();
				try (var result = sql.executeQuery("""
						SELECT google_sub, role FROM users JOIN short_links ON users.id = owner_id
						WHERE code = 'OldAdmin' AND created_with_key
						""")) {
					assertThat(result.next()).isTrue();
					assertThat(result.getString("google_sub")).isEqualTo("old-subject");
					assertThat(result.getString("role")).isEqualTo("ADMIN");
				}
				assertThatThrownBy(() -> sql.execute("""
						INSERT INTO short_links (code, target_url) VALUES ('Missing', 'https://example.org/another')
						""")).isInstanceOfSatisfying(SQLException.class, error -> assertThat(error.getSQLState()).isEqualTo("23502"));
			}
		}
	}

	@Test
	void expiryIndexBuildAllowsAnotherWriterToCommit() throws Exception {
		try (var database = new TestDatabase().postgres();
				var executor = Executors.newVirtualThreadPerTaskExecutor();
				var blocker = database.connectAsAdmin()) {
			TestDatabase.migrations(database).target("10").load().migrate();
			var admin = new JdbcTemplate(database.adminDataSource());
			// Hold the build at its first writer barrier, even on an empty database.
			blocker.setAutoCommit(false);
			try (var lock = blocker.createStatement()) {
				lock.execute("LOCK TABLE short_links IN ROW EXCLUSIVE MODE");
				var migration = executor.submit(() -> TestDatabase.migrations(database).target("11").load().migrate());
				await().atMost(Duration.ofSeconds(10)).until(() -> admin.queryForObject("""
						SELECT EXISTS (SELECT FROM pg_stat_progress_create_index
						    WHERE relid = 'short_links'::regclass AND command = 'CREATE INDEX CONCURRENTLY')
						""", Boolean.class));

				try (var writer = database.connectAsAdmin(); var sql = writer.createStatement()) {
					sql.execute("SET ROLE shortener_app");
					sql.execute("SET lock_timeout = '2s'");
					assertThat(sql.executeUpdate("""
							INSERT INTO short_links (owner_id, code, target_url, expires_at)
							SELECT id, 'During11', 'https://example.org/', now() + interval '1 hour' FROM users
							""")).isOne();
				}
				assertThat(migration.isDone()).isFalse();
				blocker.commit();
				assertThat(migration.get(15, TimeUnit.SECONDS).success).isTrue();
			}
			assertThat(admin.queryForObject("""
					SELECT indisvalid AND indisready FROM pg_index
					WHERE indexrelid = 'short_links_owner_expiry_idx'::regclass
					""", Boolean.class)).isTrue();
			assertThat(admin.queryForObject("SELECT count(*) FROM short_links WHERE code = 'During11'", Integer.class)).isOne();
		}
	}

	@Test
	void flywayRejectsChangesToAnAppliedMigration(@Autowired Flyway flyway, @TempDir Path copy) throws Exception {
		assertThat(flyway.getConfiguration().isValidateOnMigrate()).isTrue();
		flyway.validate();
		// Keep both the original scripts and the database history untouched.
		try (var scripts = Files.list(Path.of("src/main/resources/db/migration"))) {
			for (Path script : scripts.toList()) Files.copy(script, copy.resolve(script.getFileName()));
		}
		Path firstMigration = copy.resolve("V1__create_short_links.sql");
		Files.writeString(firstMigration, "\nSELECT 1;\n", StandardOpenOption.APPEND);

		var changed = Flyway.configure().configuration(flyway.getConfiguration())
				.locations("filesystem:" + copy).load();
		var result = changed.validateWithResult();
		assertThat(result.validationSuccessful).isFalse();
		assertThat(result.invalidMigrations).singleElement().satisfies(migration -> {
			assertThat(migration.version).isEqualTo("1");
			assertThat(migration.errorDetails.errorCode).isEqualTo(CoreErrorCode.CHECKSUM_MISMATCH);
		});
		flyway.validate();
	}

	@Test
	void setupCanRunAgainAfterFlywayWithoutChangingApplicationAccess() throws Exception {
		try (var connection = postgres.connectAsAdmin(); var administrator = connection.createStatement()) {
			administrator.execute(Files.readString(Path.of(TestDatabase.ROLE_SETUP)));
		}
		accessCheck.verifyApplicationAccess();
	}

	@ParameterizedTest
	@CsvSource(delimiter = '|', value = {
			"ALTER ROLE shortener_app NOLOGIN                     | Login is disabled for shortener_app",
			"GRANT shortener_migrator TO shortener_app            | shortener_app must not be a member",
			"GRANT pg_monitor TO shortener_migrator               | shortener_migrator must not be a member",
			"GRANT CREATE ON DATABASE test TO shortener_app       | must not be able to create schemas",
			"ALTER TABLE public.users OWNER TO shortener_app      | Expected shortener_migrator to own public.users",
			"CREATE TABLE public.unexpected(id int); ALTER TABLE public.unexpected OWNER TO shortener_app | must not own"
	})
	void setupRejectsUnexpectedAccountsAndOwners(String change, String reason) throws Exception {
		var setup = Files.readString(Path.of(TestDatabase.ROLE_SETUP));
		try (var connection = postgres.connectAsAdmin(); var administrator = connection.createStatement()) {
			// Keep the simulated misconfiguration in the same transaction as setup.
			connection.setAutoCommit(false);
			administrator.execute(change);
			assertThatThrownBy(() -> administrator.execute(setup))
					.isInstanceOf(SQLException.class).hasMessageContaining(reason);
			connection.rollback();
		}
	}

	@ParameterizedTest
	@CsvSource(delimiter = '|', value = {
			"ALTER ROLE shortener_app CREATEDB                          | administrative rights",
			"GRANT CREATE ON SCHEMA public TO shortener_app             | CREATE privileges",
			"GRANT shortener_migrator TO shortener_app                 | memberships",
			"CREATE TEMP TABLE short_links (code text)                 | search path",
			"ALTER TABLE public.users OWNER TO shortener_app           | own public.users",
			"GRANT UPDATE (target_url) ON short_links TO shortener_app | UPDATE on public.short_links",
			"GRANT UPDATE (role) ON users TO PUBLIC                    | UPDATE on public.users",
			"REVOKE INSERT (title) ON short_links FROM shortener_app   | INSERT on public.short_links",
			"GRANT SELECT ON flyway_schema_history TO shortener_app    | SELECT on public.flyway_schema_history",
			"GRANT DELETE ON short_links TO shortener_app              | administrative privileges",
			"GRANT SELECT (id) ON users TO shortener_app WITH GRANT OPTION | administrative privileges"
	})
	void startupRejectsExtraOrMissingPermissions(String change, String reason) throws Exception {
		try (var connection = postgres.connectAsAdmin(); var administrator = connection.createStatement()) {
			connection.setAutoCommit(false);
			administrator.execute(change);
			administrator.execute("SET LOCAL ROLE shortener_app");
			boolean suppressConnectionClose = true;
			var dataSource = new SingleConnectionDataSource(connection, suppressConnectionClose);
			var database = new DatabaseAccessRepository(JdbcClient.create(dataSource));
			var check = new DatabaseAccessCheck(database);
			assertThatThrownBy(check::verifyApplicationAccess)
					.isInstanceOf(IllegalStateException.class).hasMessageContaining(reason);
			connection.rollback();
		}
	}

	@ParameterizedTest
	@ValueSource(strings = {
			"UPDATE users SET role = 'ADMIN' WHERE false",
			"UPDATE users SET google_sub = 'another-account' WHERE false",
			"INSERT INTO users (id) SELECT gen_random_uuid() WHERE false",
			"INSERT INTO users (role) SELECT 'ADMIN' WHERE false",
			"SELECT created_with_key FROM short_links WHERE false",
			"INSERT INTO short_links (created_with_key) SELECT true WHERE false",
			"UPDATE short_links SET target_url = 'https://example.org' WHERE false",
			"UPDATE short_links SET owner_id = owner_id WHERE false",
			"DELETE FROM short_links WHERE false",
			"INSERT INTO short_links (code, target_url, created_at) SELECT 'Test0000', 'https://example.org', now() WHERE false",
			"SELECT * FROM flyway_schema_history LIMIT 0"
	})
	void postgresRejectsForbiddenActionsEvenWhenNoRowsMatch(String sql) {
		assertThatThrownBy(() -> application.execute(sql))
				.rootCause().isInstanceOfSatisfying(SQLException.class,
						error -> assertThat(error.getSQLState()).isEqualTo("42501"));
	}
}
