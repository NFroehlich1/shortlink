package com.example.shortener.link;

import java.text.Normalizer;
import java.util.regex.Pattern;

/** A normalized private title. An explicit empty title clears the previous one. */
public record LinkTitle(String value) {
	static final int MAX_CODE_POINTS = 80;
	private static final Pattern SPACES = Pattern.compile("\\p{Zs}+");
	private static final Pattern INVALID = Pattern.compile("[\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}\\u202a-\\u202e\\u2066-\\u2069]");

	static final LinkTitle UNTITLED = new LinkTitle("");

	public LinkTitle {
		if (value == null || INVALID.matcher(value).find()) throw new Invalid();
		String singleSpaced = SPACES.matcher(value).replaceAll(" ").strip();
		value = Normalizer.normalize(singleSpaced, Normalizer.Form.NFC);
		if (value.codePointCount(0, value.length()) > MAX_CODE_POINTS) throw new Invalid();
	}

	// Creation and stored rows allow a missing title. Edits require an explicit value.
	static LinkTitle fromNullable(String value) {
		return value == null ? UNTITLED : new LinkTitle(value);
	}

	boolean isEmpty() {
		return value.isEmpty();
	}

	String valueOrNull() {
		return isEmpty() ? null : value;
	}

	static final class Invalid extends RuntimeException {}
	static final class Duplicate extends RuntimeException {}
}
