package com.example.shortener.database;

import java.io.IOException;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.Properties;
import java.util.UUID;

import org.springframework.jdbc.datasource.DriverManagerDataSource;

import static org.awaitility.Awaitility.await;

/** One disposable database per test context. No host volumes or Docker socket in the container. */
public final class TestPostgres implements AutoCloseable {
	private static final String ADMIN = "postgres";
	private static final Duration COMMAND_TIMEOUT = Duration.ofSeconds(5);
	private static final int CONNECTION_TIMEOUT_SECONDS = 3;
	private static final Duration START_TIMEOUT = Duration.ofMinutes(2);
	private static final Duration STOP_TIMEOUT = Duration.ofSeconds(10);

	// Keep a copy of stdin for the watcher. EOF also arrives if the test JVM dies.
	// The entrypoint replaces this shell with postgres, so SIGINT requests a fast shutdown.
	private static final String STOP_WHEN_INPUT_CLOSES = """
			exec 3<&0
			(read -r _ <&3 || kill -INT "$$") &
			exec docker-entrypoint.sh
			""";

	private final String name = "shortlink-test-" + UUID.randomUUID();
	private final String password = UUID.randomUUID().toString();
	private final Process container;
	private String jdbcUrl;

	private TestPostgres(Properties compose) throws IOException {
		String image = compose.getProperty("services.db.image", "");
		if (!image.matches("dhi\\.io/postgres@sha256:[a-f0-9]{64}")) {
			throw new IllegalStateException("Pin the Docker Hardened PostgreSQL image by digest in compose.yaml");
		}
		String user = compose.getProperty("services.db.user");
		String initArguments = compose.getProperty("services.db.environment.POSTGRES_INITDB_ARGS");
		var run = new ProcessBuilder("docker", "run", "--rm", "--interactive", "--init", "--name", name,
				"--user", user, "--cap-drop=ALL", "--security-opt=no-new-privileges",
				"--publish", "127.0.0.1::5432", "--env", "POSTGRES_PASSWORD", "--env", "POSTGRES_DB=test",
				"--env", "POSTGRES_INITDB_ARGS=" + initArguments,
				"--entrypoint", "/bin/bash", image, "-c", STOP_WHEN_INPUT_CLOSES);
		run.environment().put("POSTGRES_PASSWORD", password);
		container = run.redirectOutput(ProcessBuilder.Redirect.DISCARD)
				.redirectError(ProcessBuilder.Redirect.DISCARD).start();
	}

	static TestPostgres start(Properties compose) throws Exception {
		var database = new TestPostgres(compose);
		try {
			await("local PostgreSQL connection").atMost(START_TIMEOUT).until(database::isReady);
			return database;
		} catch (Exception failure) {
			database.close();
			throw failure;
		}
	}

	private boolean isReady() throws IOException, InterruptedException {
		if (!container.isAlive()) {
			throw new IllegalStateException("Test database exited early. Check Docker and access to dhi.io/postgres.");
		}
		if (jdbcUrl == null) {
			String address = runDockerCommand("docker", "port", name, "5432/tcp");
			if (!address.matches("127\\.0\\.0\\.1:[0-9]+")) {
				return false;
			}
			jdbcUrl = "jdbc:postgresql://" + address + "/test?connectTimeout=" + CONNECTION_TIMEOUT_SECONDS;
		}
		try (var connection = connectAsAdmin()) {
			return connection.isValid(CONNECTION_TIMEOUT_SECONDS);
		} catch (SQLException startingUp) {
			return false;
		}
	}

	private static String runDockerCommand(String... command) throws IOException, InterruptedException {
		var process = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.DISCARD).start();
		if (!process.waitFor(COMMAND_TIMEOUT)) {
			process.destroyForcibly();
			throw new IOException("Docker did not respond to " + command[1]);
		}
		try (var output = process.inputReader()) {
			return output.lines().findFirst().orElse("").strip();
		}
	}

	String operatingSystemUser() throws IOException, InterruptedException {
		return runDockerCommand("docker", "exec", name, "id", "-un");
	}

	String getJdbcUrl() {
		return jdbcUrl;
	}

	DriverManagerDataSource adminDataSource() {
		return new DriverManagerDataSource(jdbcUrl, ADMIN, password);
	}

	public Connection connectAsAdmin() throws SQLException {
		return adminDataSource().getConnection();
	}

	@Override
	public void close() throws IOException, InterruptedException {
		container.getOutputStream().close();
		if (!container.waitFor(STOP_TIMEOUT)) {
			runDockerCommand("docker", "rm", "--force", name);
			throw new IOException("PostgreSQL failed to stop on input close: " + name);
		}
	}
}
