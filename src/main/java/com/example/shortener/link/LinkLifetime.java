package com.example.shortener.link;

import java.util.regex.Pattern;

/** A link's duration, independent of when PostgreSQL starts the clock. */
record LinkLifetime(int minutes) {
	static final int MAX_DAYS = 365;
	private static final int MINUTES_PER_HOUR = 60;
	private static final int MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
	private static final int MAX_MINUTES = MAX_DAYS * MINUTES_PER_DAY;
	// The amount must fit in an int and the unit takes one character.
	private static final int MAX_TEXT_LENGTH = Integer.toString(Integer.MAX_VALUE).length() + 1;
	private static final Pattern FORMAT = Pattern.compile("(?<amount>[1-9][0-9]*)(?<unit>[a-z])");
	static final LinkLifetime NEVER = new LinkLifetime(0);

	LinkLifetime {
		if (minutes < 0 || minutes > MAX_MINUTES) throw new Invalid();
	}

	static LinkLifetime parse(String value) {
		if ("never".equals(value)) return NEVER;
		if (value == null || value.length() > MAX_TEXT_LENGTH) throw new Invalid();
		var match = FORMAT.matcher(value);
		if (!match.matches()) throw new Invalid();

		int amount = parseAmount(match.group("amount"));
		int minutesPerUnit = switch (match.group("unit")) {
			case "m" -> 1;
			case "h" -> MINUTES_PER_HOUR;
			case "d" -> MINUTES_PER_DAY;
			default -> throw new Invalid();
		};
		// Check the limit before multiplication so a large input cannot overflow into a valid duration.
		if (amount > MAX_MINUTES / minutesPerUnit) throw new Invalid();
		return new LinkLifetime(amount * minutesPerUnit);
	}

	private static int parseAmount(String digits) {
		try {
			return Integer.parseInt(digits);
		} catch (NumberFormatException tooLarge) {
			throw new Invalid();
		}
	}

	static final class Invalid extends RuntimeException {}
}
