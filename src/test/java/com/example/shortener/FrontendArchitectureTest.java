package com.example.shortener;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class FrontendArchitectureTest {
	private static final Path STATIC = Path.of("src/main/resources/static");
	// The application uses literal ES module imports, including import('./dashboard.js').
	private static final Pattern IMPORT = Pattern.compile("(?:\\bfrom\\s+|\\bimport\\s*\\(?\\s*)['\"]([^'\"]+)['\"]");

	@Test
	void appReachesEveryModuleWithoutCircularImports() throws IOException {
		Set<Path> visited = new HashSet<>();
		visit(Path.of("app.js"), new LinkedHashSet<>(), visited);
		try (var files = Files.walk(STATIC)) {
			var scripts = files.filter(file -> file.toString().endsWith(".js")).map(STATIC::relativize).toList();
			assertThat(visited).containsExactlyInAnyOrderElementsOf(scripts);
		}
	}

	private static void visit(Path module, Set<Path> ancestors, Set<Path> visited) throws IOException {
		if (visited.contains(module)) return;
		assertThat(ancestors).as("Import cycle ending at %s", module).doesNotContain(module);
		ancestors.add(module);

		var imports = IMPORT.matcher(Files.readString(STATIC.resolve(module)));
		while (imports.find()) {
			String specifier = imports.group(1);
			assertThat(specifier).as("Local import in %s", module).startsWith(".");
			Path dependency = module.resolveSibling(specifier).normalize();
			assertThat(dependency.startsWith("..")).as("Import outside static in %s", module).isFalse();
			checkBoundary(module, dependency);
			visit(dependency, ancestors, visited);
		}
		ancestors.remove(module);
		visited.add(module);
	}

	private static void checkBoundary(Path module, Path dependency) {
		if (!dependency.startsWith("features") || module.equals(Path.of("app.js"))) return;
		assertThat(module.startsWith("features")).as("Feature import in %s", module).isTrue();
		if (module.getName(1).equals(dependency.getName(1))) return;

		// Only the shortener consumes the link API, validation and display helpers across features.
		assertThat(module.startsWith("features/shortener"))
				.as("Unexpected import of %s in %s", dependency, module).isTrue();
		assertThat(dependency).isIn(Path.of("features/links/linkApi.js"),
				Path.of("features/links/linkValidation.js"), Path.of("features/links/linkDisplay.js"));
	}
}
