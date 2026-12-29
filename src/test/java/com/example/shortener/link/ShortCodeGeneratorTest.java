package com.example.shortener.link;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ShortCodeGeneratorTest {

	@Test
	void generatesEightAsciiLettersOrDigits() {
		var generator = new ShortCodeGenerator();
		for (int i = 0; i < 1000; i++) {
			ShortCode code = generator.generate();
			assertThat(code.value()).matches("[A-Za-z0-9]{8}");
		}
	}
}
