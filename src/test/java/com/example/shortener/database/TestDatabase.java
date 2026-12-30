package com.example.shortener.database;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.configuration.FluentConfiguration;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.core.io.FileSystemResource;
import org.springframework.test.context.DynamicPropertyRegistrar;

@TestConfiguration(proxyBeanMethods = false)
public class TestDatabase {
	static final String ROLE_SETUP = "db/roles.sql";
	private static final String APPLICATION_USER = "shortener_app";
	private static final String APPLICATION_PASSWORD = "test-runtime";
	static final String MIGRATION_USER = "shortener_migrator";
	static final String MIGRATION_PASSWORD = "test-migration";

	// Only fixed test credentials are used to initialize disposable PostgreSQL containers.
	static final String SET_TEST_PASSWORDS = """
			ALTER ROLE %s PASSWORD '%s';
			ALTER ROLE %s PASSWORD '%s';
			""".formatted(APPLICATION_USER, APPLICATION_PASSWORD, MIGRATION_USER, MIGRATION_PASSWORD);

	// Match the application's PostgreSQL session lock when testing upgrades outside Spring.
	static FluentConfiguration migrations(TestPostgres database) {
		return Flyway.configure().dataSource(database.getJdbcUrl(), MIGRATION_USER, MIGRATION_PASSWORD)
				.configuration(Map.of("flyway.postgresql.transactional.lock", "false"));
	}

	static TestPostgres emptyDatabase() throws Exception {
		var compose = new YamlPropertiesFactoryBean();
		compose.setResources(new FileSystemResource("compose.yaml"));
		return TestPostgres.start(compose.getObject());
	}

	@Bean(destroyMethod = "close")
	TestPostgres postgres() throws Exception {
		var postgres = emptyDatabase();
		try (var connection = postgres.connectAsAdmin(); var admin = connection.createStatement()) {
			admin.execute(Files.readString(Path.of(ROLE_SETUP)));
			admin.execute(SET_TEST_PASSWORDS);
			return postgres;
		} catch (Exception failure) {
			postgres.close();
			throw failure;
		}
	}

	@Bean
	DynamicPropertyRegistrar databaseConnections(TestPostgres postgres) {
		return properties -> {
			properties.add("spring.datasource.url", postgres::getJdbcUrl);
			properties.add("spring.datasource.username", () -> APPLICATION_USER);
			properties.add("spring.datasource.password", () -> APPLICATION_PASSWORD);
			properties.add("spring.flyway.user", () -> MIGRATION_USER);
			properties.add("spring.flyway.password", () -> MIGRATION_PASSWORD);
		};
	}
}
