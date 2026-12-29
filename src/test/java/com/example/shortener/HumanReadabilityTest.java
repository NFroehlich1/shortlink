package com.example.shortener;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;

import com.sun.source.tree.ConditionalExpressionTree;
import com.sun.source.tree.ExpressionTree;
import com.sun.source.tree.MethodInvocationTree;
import com.sun.source.tree.NewClassTree;
import com.sun.source.tree.Tree;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class HumanReadabilityTest {
	@Test
	void javaDecisionsAvoidNestedTernaries() throws IOException {
		var finder = new NestedTernaryFinder();
		var locations = finder.findIn(Path.of("src"), path -> true);
		assertThat(locations).as("Separate nested decisions at %s", locations).isEmpty();
	}

	@Test
	void callsExplainAdjacentBooleanFlags() throws IOException {
		var finder = new AdjacentFlagFinder();
		var locations = finder.findIn(Path.of("src"), path -> true);
		assertThat(locations).as("Name adjacent boolean flags at %s", locations).isEmpty();
	}

	private static final class AdjacentFlagFinder extends JavaSourceCheck {
		@Override
		public Void visitMethodInvocation(MethodInvocationTree call, Source source) {
			checkArguments(call.getArguments(), source);
			return super.visitMethodInvocation(call, source);
		}

		@Override
		public Void visitNewClass(NewClassTree creation, Source source) {
			checkArguments(creation.getArguments(), source);
			return super.visitNewClass(creation, source);
		}

		private void checkArguments(List<? extends ExpressionTree> arguments, Source source) {
			boolean previousWasFlag = false;
			for (var argument : arguments) {
				boolean isFlag = argument.getKind() == Tree.Kind.BOOLEAN_LITERAL;
				if (previousWasFlag && isFlag) source.report(argument);
				previousWasFlag = isFlag;
			}
		}
	}

	private static final class NestedTernaryFinder extends JavaSourceCheck {
		private boolean insideTernary;

		@Override
		public Void visitConditionalExpression(ConditionalExpressionTree decision, Source source) {
			if (insideTernary) {
				source.report(decision);
				return null;
			}
			insideTernary = true;
			super.visitConditionalExpression(decision, source);
			insideTernary = false;
			return null;
		}
	}
}
