package com.example.shortener;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.spi.ToolProvider;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ArchitectureTest {
	private static final String ROOT = UrlShortenerApplication.class.getPackageName() + ".";
	private static final String LINK = ROOT + "link.";
	private static final String REPOSITORY = LINK + "ShortLinkRepository";
	private static List<Edge> edges;

	private record Edge(String from, String to) {}

	@BeforeAll
	static void inspectApplicationBytecode() throws Exception {
		var location = UrlShortenerApplication.class.getProtectionDomain().getCodeSource().getLocation();
		var jdeps = ToolProvider.findFirst("jdeps").orElseThrow(() -> new IllegalStateException("Run tests with a full JDK"));
		var output = new StringWriter();
		var writer = new PrintWriter(output);
		int status = jdeps.run(writer, writer, "-verbose:class", "-filter:none", Path.of(location.toURI()).toString());
		assertThat(status).as("jdeps: %s", output).isZero();

		// Ignore the final module/location column, which varies by JDK locale.
		var row = Pattern.compile("(?m)^\\h*(" + Pattern.quote(ROOT) + "\\S+)\\h+->\\h+(\\S+)");
		edges = row.matcher(output.toString()).results().map(m -> new Edge(m.group(1), m.group(2))).toList();
		assertThat(edges).as("jdeps must report application references").isNotEmpty();
	}

	@Test
	void onlyTheServiceUsesTheRepository() {
		assertThat(edges).filteredOn(e -> e.to.equals(REPOSITORY))
				.extracting(Edge::from).filteredOn(name -> !isGeneratedRepositoryHelper(name))
				.containsOnly(LINK + "ShortLinkService");
	}

	// javac may generate a synthetic switch table. A handwritten nested class still counts.
	private static boolean isGeneratedRepositoryHelper(String name) {
		if (!name.startsWith(REPOSITORY + "$")) return false;
		try {
			var type = Class.forName(name, false, ArchitectureTest.class.getClassLoader());
			return type.isSynthetic() && type.getNestHost().getName().equals(REPOSITORY);
		} catch (ClassNotFoundException missing) {
			throw new AssertionError("Cannot inspect repository dependency " + name, missing);
		}
	}

	@Test
	void jdbcStaysInTheRepositories() {
		assertThat(edges).filteredOn(e -> e.to.startsWith("org.springframework.jdbc.")
				|| e.to.startsWith("java.sql.") || e.to.startsWith("javax.sql."))
				.extracting(Edge::from).containsOnly(REPOSITORY, ROOT + "security.OwnerRepository",
						ROOT + "admin.AdminRepository", ROOT + "database.DatabaseAccessRepository");
	}

	@Test
	void linkLogicDoesNotDependOnHttp() {
		assertThat(edges).filteredOn(e -> e.from.startsWith(LINK) && (e.to.startsWith("org.springframework.web.")
				|| e.to.startsWith("org.springframework.http.") || e.to.startsWith("jakarta.servlet.")))
				.extracting(Edge::from).isSubsetOf(LINK + "ShortLinkController", LINK + "ShortLinkExceptionHandler");
	}

	@Test
	void linkValuesStayIndependentOfFrameworks() {
		var values = Set.of(LINK + "ShortCode", LINK + "LinkTitle", LINK + "LinkLifetime",
				LINK + "LinkDraft", LINK + "ShortLink", LINK + "LinkStatusFilter");
		assertThat(edges).filteredOn(e -> values.contains(e.from.split("\\$", 2)[0]))
				.filteredOn(e -> !e.to.startsWith("java.") && !e.to.startsWith(ROOT))
				.isEmpty();
	}

	@Test
	void applicationPackagesHaveNoCycles() {
		Map<String, Set<String>> graph = new HashMap<>();
		for (var edge : edges) {
			if (!edge.to.startsWith(ROOT)) continue;
			String from = edge.from.substring(0, edge.from.lastIndexOf('.'));
			String to = edge.to.substring(0, edge.to.lastIndexOf('.'));
			if (!from.equals(to)) graph.computeIfAbsent(from, key -> new HashSet<>()).add(to);
		}
		var checked = new HashSet<String>();
		for (String node : graph.keySet()) visit(node, graph, new LinkedHashSet<>(), checked);
	}

	private static void visit(String node, Map<String, Set<String>> graph, Set<String> path, Set<String> checked) {
		if (checked.contains(node)) return;
		assertThat(path).as("Package cycle ending at %s", node).doesNotContain(node);
		path.add(node);
		for (String next : graph.getOrDefault(node, Set.of())) visit(next, graph, path, checked);
		path.remove(node);
		checked.add(node);
	}
}
