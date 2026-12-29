package com.example.shortener;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import javax.tools.ToolProvider;

import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.Tree;
import com.sun.source.util.JavacTask;
import com.sun.source.util.SourcePositions;
import com.sun.source.util.TreeScanner;
import com.sun.source.util.Trees;

abstract class JavaSourceCheck extends TreeScanner<Void, JavaSourceCheck.Source> {
	List<String> findIn(Path root, Predicate<Path> include) throws IOException {
		var compiler = ToolProvider.getSystemJavaCompiler();
		try (var files = Files.walk(root);
				var manager = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
			var paths = files.filter(path -> path.toString().endsWith(".java")).filter(include).sorted().toList();
			var units = manager.getJavaFileObjectsFromPaths(paths);
			var parser = (JavacTask) compiler.getTask(null, manager, null, null, null, units);
			return findLocations(parser);
		}
	}

	private List<String> findLocations(JavacTask parser) throws IOException {
		var positions = Trees.instance(parser).getSourcePositions();
		var locations = new ArrayList<String>();
		for (var unit : parser.parse()) scan(unit, new Source(unit, positions, locations));
		return locations;
	}

	record Source(CompilationUnitTree unit, SourcePositions positions, List<String> locations) {
		void report(Tree node) {
			long start = positions.getStartPosition(unit, node);
			long line = unit.getLineMap().getLineNumber(start);
			// Never put source text in diagnostics. Test configuration may contain credentials.
			locations.add(unit.getSourceFile().getName() + ":" + line);
		}
	}
}
