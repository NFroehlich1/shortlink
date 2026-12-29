package com.example.shortener.link;

enum LinkStatusFilter {
	ALL, ACTIVE, EXPIRING_SOON, EXPIRED;

	static LinkStatusFilter parse(String status) {
		return switch (status) {
			case null -> ALL;
			case "all" -> ALL;
			case "active" -> ACTIVE;
			case "expiring-soon" -> EXPIRING_SOON;
			case "expired" -> EXPIRED;
			default -> throw new Invalid();
		};
	}

	static final class Invalid extends RuntimeException {}
}
