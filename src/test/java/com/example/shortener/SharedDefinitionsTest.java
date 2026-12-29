package com.example.shortener;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Set;
import java.util.function.Predicate;

import com.sun.source.tree.LiteralTree;
import org.junit.jupiter.api.Test;

import com.example.shortener.config.ApiRoutes;
import com.example.shortener.config.MetricNames;

import static org.assertj.core.api.Assertions.assertThat;

class SharedDefinitionsTest {
	private static final Path APPLICATION = Path.of("src/main/java");
	private static final Path TESTS = Path.of("src/test/java");

	@Test
	void applicationRoutesBelongToApiRoutes() throws IOException {
		checkForCopies(APPLICATION, ApiRoutes.class, text -> text.startsWith(ApiRoutes.API_PREFIX)
				|| text.startsWith(ApiRoutes.REDIRECT_PREFIX) || text.equals(ApiRoutes.GOOGLE_CALLBACK));
	}

	@Test
	void sharedMetricNamesBelongToMetricNames() throws IOException {
		var names = Set.of(MetricNames.LIST_TIMER, MetricNames.CODE_COLLISIONS, MetricNames.SHARED_LOOKUPS,
				MetricNames.HTTP_REQUESTS, MetricNames.ERROR_CODE_TAG, MetricNames.FAILED_LOGINS);
		checkForCopies(APPLICATION, MetricNames.class, names::contains);
	}

	@Test
	void testGoogleCredentialsHaveOneDefinition() throws IOException {
		checkForCopies(TESTS, IntegrationTestSupport.class,
				text -> text.lines().map(String::strip).anyMatch(SharedDefinitionsTest::definesGoogleSecret));
	}

	private static boolean definesGoogleSecret(String line) {
		String key = IntegrationTestSupport.GOOGLE_SECRET_PROPERTY;
		if (!line.startsWith(key)) return false;
		String suffix = line.substring(key.length()).stripLeading();
		return suffix.isEmpty() || suffix.startsWith("=") || suffix.startsWith(":");
	}

	// Compiled bytecode cannot distinguish an inlined constant from a copied string.
	// Parse Java literals so examples in comments stay out of the check.
	private static void checkForCopies(Path root, Class<?> owner, Predicate<String> isCopy) throws IOException {
		Path definition = root.resolve(owner.getName().replace('.', '/') + ".java");
		assertThat(definition).isRegularFile();
		var finder = new DuplicateFinder(isCopy);
		var locations = finder.findIn(root, path -> !path.equals(definition));
		assertThat(locations).as("Use %s for the values at %s", owner.getSimpleName(), locations).isEmpty();
	}

	private static final class DuplicateFinder extends JavaSourceCheck {
		private final Predicate<String> isCopy;

		DuplicateFinder(Predicate<String> isCopy) {
			this.isCopy = isCopy;
		}

		@Override
		public Void visitLiteral(LiteralTree literal, Source source) {
			if (literal.getValue() instanceof String text && isCopy.test(text)) source.report(literal);
			return null;
		}
	}
}
