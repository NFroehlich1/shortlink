package com.example.shortener;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import static org.assertj.core.api.Assertions.assertThat;

// Opt in with ./mvnw -Dtest=MutationChecks test. Each child build runs only its selected tests.
class MutationChecks {
	private static final Path APPLICATION = Path.of("src/main/java/com/example/shortener");
	private static final Path TESTS = Path.of("src/test/java/com/example/shortener");
	private static final Path SERVICE = APPLICATION.resolve("link/ShortLinkService.java");
	private static final Path LOOKUPS = APPLICATION.resolve("link/RedirectLookups.java");
	private static final Path CONTROLLER = APPLICATION.resolve("link/ShortLinkController.java");
	private static final Path TARGET_VALIDATOR = APPLICATION.resolve("link/TargetUrlValidator.java");
	private static final String RACE = "link.RedirectLookupsTest#earlierMissCannotRemoveANewerLookup";
	private static final String PRIVATE_TEST_MARKER = "synthetic-value-must-stay-out-of-diagnostics";

	private enum TestRun { BASELINE, MUTATION }

	record Mutation(Path file, String original, String replacement, String testSelector, String diagnostic) {
		String testClass() {
			return testSelector.substring(0, testSelector.indexOf('#'));
		}

		String testMethod() {
			return testSelector.substring(testSelector.indexOf('#') + 1);
		}

		String applyTo(Path project) throws IOException {
			Path copy = project.resolve(file);
			String source = Files.readString(copy);
			int start = source.indexOf(original);
			assertThat(start).as("Mutation must match exactly once in %s", file)
					.isNotNegative().isEqualTo(source.lastIndexOf(original));
			long line = 1 + source.substring(0, start).chars().filter(character -> character == '\n').count();
			Files.writeString(copy, source.replace(original, replacement));
			return file.getFileName() + ":" + line;
		}

		@Override
		public String toString() {
			return testSelector + " [" + diagnostic + "]";
		}
	}

	static List<Mutation> mutations() {
		return List.of(
				new Mutation(LOOKUPS, "inFlight.remove(code, pending);", "inFlight.remove(code);",
						RACE, "A and B read once each, C shares B"),
				new Mutation(LOOKUPS, "inFlight.remove(code);", "",
						RACE, "B must start a fresh lookup after insert"),
				new Mutation(SERVICE, "MAX_GENERATION_ATTEMPTS = 5", "MAX_GENERATION_ATTEMPTS = 4",
						"link.ShortLinkServiceTest#stopsAfterFiveConflicts", "Collision retry budget"),
				new Mutation(TARGET_VALIDATOR, "value.length() > MAX_LENGTH", "value.length() > MAX_LENGTH + 1",
						"link.TargetUrlValidatorTest#enforcesTheLengthLimitBeforeEncoding", "Reject 2,049 characters"),
				new Mutation(TARGET_VALIDATOR, "encoded.length() > MAX_ENCODED_LENGTH", "encoded.length() > MAX_ENCODED_LENGTH + 1",
						"link.TargetUrlValidatorTest#limitsTheEncodedLocationWithoutDoubleEncodingEscapes", "Reject 4,097 encoded bytes"),
				new Mutation(TARGET_VALIDATOR, "length > MAX_HOST_LENGTH", "length > MAX_HOST_LENGTH + 1",
						"link.TargetUrlValidatorTest#limitsHostExcludingTheRootDotAndPort", "Reject 254-byte host"),
				new Mutation(TARGET_VALIDATOR, "end - start > MAX_LABEL_LENGTH", "end - start > MAX_LABEL_LENGTH + 1",
						"link.TargetUrlValidatorTest#limitsEachDomainLabel", "Reject 64-byte label"),
				new Mutation(TARGET_VALIDATOR, "Inet4Address.ofPosixLiteral(name);", "",
						"link.TargetUrlValidatorTest#numericHostMustFitAnIpv4Address", "Reject IPv4 overflow"),
				new Mutation(TARGET_VALIDATOR, "if (zone >= 0)", "if (zone == 0)",
						"link.TargetUrlValidatorTest#rejectsAnIpv6ZoneAtThePercentSign", "Reject scoped IPv6"),
				new Mutation(APPLICATION.resolve("security/TokenBucket.java"),
						"elapsedNanos >= refillNanos", "elapsedNanos > refillNanos",
						"security.TokenBucketTest#refillsAtExactIntervalsAndCapsAccumulatedTokens", "Only one token at the refill boundary"),
				new Mutation(CONTROLLER, "class ShortLinkController {", "class ShortLinkController { ShortLinkRepository bypass;",
						"ArchitectureTest#onlyTheServiceUsesTheRepository", "ShortLinkController"),
				new Mutation(APPLICATION.resolve("link/ShortLinkRepository.java"), "class ShortLinkRepository {",
						"class ShortLinkRepository { static class Bypass { ShortLinkRepository repository; }",
						"ArchitectureTest#onlyTheServiceUsesTheRepository", "ShortLinkRepository$Bypass"),
				new Mutation(CONTROLLER, "class ShortLinkController {", "class ShortLinkController { java.sql.Connection db;",
						"ArchitectureTest#jdbcStaysInTheRepositories", "ShortLinkController"),
				new Mutation(SERVICE, "class ShortLinkService {", "class ShortLinkService { org.springframework.http.HttpStatus status;",
						"ArchitectureTest#linkLogicDoesNotDependOnHttp", "ShortLinkService"),
				new Mutation(APPLICATION.resolve("link/LinkTitle.java"),
						"record LinkTitle(String value) {",
						"record LinkTitle(String value) { static com.fasterxml.jackson.annotation.JsonInclude json;",
						"ArchitectureTest#linkValuesStayIndependentOfFrameworks", "LinkTitle"),
				new Mutation(APPLICATION.resolve("config/ShortenerProperties.java"),
						"record ShortenerProperties(URI publicBaseUrl) {",
						"record ShortenerProperties(URI publicBaseUrl) { static com.example.shortener.link.ShortLink link;",
						"ArchitectureTest#applicationPackagesHaveNoCycles", "Package cycle"),
				new Mutation(CONTROLLER, "@GetMapping(ApiRoutes.REDIRECT)", "@GetMapping(\"/r/{code}\")",
						"SharedDefinitionsTest#applicationRoutesBelongToApiRoutes", "Use ApiRoutes"),
				new Mutation(APPLICATION.resolve("admin/SystemMetrics.java"),
						"readCounter(MetricNames.CODE_COLLISIONS)", "readCounter(\"shortlink.code.collisions\")",
						"SharedDefinitionsTest#sharedMetricNamesBelongToMetricNames", "Use MetricNames"),
				new Mutation(APPLICATION.resolve("admin/TrafficHistory.java"),
						"TimeUnit.MILLISECONDS.toMinutes(timeMillis)", "TimeUnit.SECONDS.toMinutes(timeMillis)",
						"admin.TrafficHistoryTest#subtractsConsecutiveCounterReadingsToGetTrafficPerMinute",
						"Consecutive minutes must stay separate"),
				new Mutation(APPLICATION.resolve("link/LinkLifetime.java"),
						"if (amount > MAX_MINUTES / minutesPerUnit) throw new Invalid();", "",
						"link.LinkLifetimeTest#rejectsADayCountThatWouldOverflowIntoAValidDuration",
						"Reject overflow before converting days to minutes"),
				new Mutation(SERVICE, "duration == null ? LinkLifetime.NEVER : LinkLifetime.parse(duration)",
						"duration == null ? LinkLifetime.NEVER : (duration.isEmpty() ? LinkLifetime.NEVER : LinkLifetime.parse(duration))",
						"HumanReadabilityTest#javaDecisionsAvoidNestedTernaries", "Separate nested decisions"),
				new Mutation(SERVICE, "String duration = request.validFor();",
						"java.util.List.of(true, false); String duration = request.validFor();",
						"HumanReadabilityTest#callsExplainAdjacentBooleanFlags", "Name adjacent boolean flags"),
				new Mutation(TESTS.resolve("admin/AdminRepositoryIntegrationTest.java"),
						"@SpringBootTest", "@SpringBootTest(properties = \"app.google.client-secret=" + PRIVATE_TEST_MARKER + "\")",
						"SharedDefinitionsTest#testGoogleCredentialsHaveOneDefinition", "Use IntegrationTestSupport"));
	}

	@BeforeAll
	static void verifyUnmodifiedSources(@TempDir Path work) throws Exception {
		copySources(work);
		String baseline = mutations().stream().map(Mutation::testClass).distinct().collect(Collectors.joining(","));
		runTests(work, baseline, TestRun.BASELINE);
	}

	@ParameterizedTest(name = "{0}")
	@MethodSource("mutations")
	void rejectsMutation(Mutation change, @TempDir Path work) throws Exception {
		copySources(work);
		String location = change.applyTo(work);
		runTests(work, change.testSelector(), TestRun.MUTATION);
		assertExpectedFailure(work, change, location);
	}

	private static void assertExpectedFailure(Path work, Mutation change, String location) throws Exception {
		Path report = work.resolve("target/surefire-reports/TEST-com.example.shortener." + change.testClass() + ".xml");
		assertMarkerIsPrivate(report);
		var factory = DocumentBuilderFactory.newInstance();
		factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
		factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
		var suite = factory.newDocumentBuilder().parse(report.toFile()).getDocumentElement();
		var cases = suite.getElementsByTagName("testcase");
		assertThat(cases.getLength()).isEqualTo(change.testSelector().equals(RACE) ? 2 : 1);
		for (int i = 0; i < cases.getLength(); i++) {
			var test = (org.w3c.dom.Element) cases.item(i);
			assertDiagnostic(test, change, location);
		}
	}

	private static void assertDiagnostic(org.w3c.dom.Element test, Mutation change, String location) {
		assertThat(test.getAttribute("name")).startsWith(change.testMethod());
		var failure = test.getElementsByTagName("failure").item(0);
		assertThat(failure).as("Expected assertion failure for %s: %s", change.testSelector(), test.getTextContent()).isNotNull();
		String message = failure.getTextContent();
		assertThat(message).contains(change.diagnostic());
		if (change.testClass().equals("SharedDefinitionsTest") || change.testClass().equals("HumanReadabilityTest")) {
			assertThat(message).contains(location);
		}
	}

	private static void assertMarkerIsPrivate(Path output) throws IOException {
		boolean leaked = Files.readString(output).contains(PRIVATE_TEST_MARKER);
		assertThat(leaked).as("Test value exposed in %s", output.getFileName()).isFalse();
	}

	private static void copySources(Path work) throws IOException {
		Files.copy(Path.of("pom.xml"), work.resolve("pom.xml"));
		try (var paths = Files.walk(Path.of("src"))) {
			for (var file : paths.toList()) Files.copy(file, work.resolve(file));
		}
	}

	private static void runTests(Path work, String tests, TestRun mode) throws Exception {
		boolean windows = System.getProperty("os.name").startsWith("Windows");
		var wrapper = Path.of(windows ? "mvnw.cmd" : "mvnw");
		Path log = work.resolve("build.log");
		// Let Surefire report assertion failures. Compilation and Maven errors must still fail the build.
		boolean inspectFailures = mode == TestRun.MUTATION;
		var build = new ProcessBuilder(wrapper.toAbsolutePath().toString(), "-B", "-ntp", "-Dtest=" + tests,
				"-Dmaven.test.failure.ignore=" + inspectFailures, "test")
				.directory(work.toFile()).redirectErrorStream(true).redirectOutput(log.toFile()).start();
		if (!build.waitFor(2, TimeUnit.MINUTES)) {
			build.descendants().forEach(ProcessHandle::destroyForcibly);
			build.destroyForcibly();
			throw new AssertionError("Maven timed out for " + tests);
		}
		assertMarkerIsPrivate(log);
		if (build.exitValue() != 0) {
			String failure = "Maven failed for %s%n%s".formatted(tests, Files.readString(log));
			throw new AssertionError(failure);
		}
	}
}
