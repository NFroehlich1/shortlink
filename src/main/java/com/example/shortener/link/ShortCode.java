package com.example.shortener.link;

import java.time.Instant;

/** A case-sensitive URL segment, valid for both generated codes and chosen aliases. */
public record ShortCode(String value) {
	private static final int MAX_LENGTH = 64;

	public ShortCode {
		if (value == null || value.isEmpty()) throw new Invalid("Enter a short code or omit customCode.", -1);
		if (value.length() > MAX_LENGTH) throw new Invalid("Use at most " + MAX_LENGTH + " characters.", MAX_LENGTH);
		validateCharacters(value);
	}

	private static void validateCharacters(String value) {
		for (int index = 0; index < value.length(); index++) {
			char character = value.charAt(index);
			if (isAsciiLetterOrDigit(character)) continue;
			if (character == '-' || character == '_') {
				boolean isAtEdge = index == 0 || index == value.length() - 1;
				if (isAtEdge) throw new Invalid("Start and end the short code with a letter or digit.", index);
				continue;
			}
			if (Character.isWhitespace(character)) {
				throw new Invalid("Replace spaces with a hyphen or underscore.", index);
			}
			throw new Invalid("Use only A-Z, a-z, digits, hyphens and underscores.", index);
		}
	}

	private static boolean isAsciiLetterOrDigit(char character) {
		boolean isLowercase = character >= 'a' && character <= 'z';
		boolean isUppercase = character >= 'A' && character <= 'Z';
		boolean isDigit = character >= '0' && character <= '9';
		return isLowercase || isUppercase || isDigit;
	}

	static final class Invalid extends RuntimeException {
		final int index;

		Invalid(String message, int index) {
			super(message);
			this.index = index;
		}
	}

	static final class Taken extends RuntimeException {
		final Instant expiredAt;

		Taken() {
			this(null);
		}

		Taken(Instant expiredAt) {
			this.expiredAt = expiredAt;
		}
	}
}
