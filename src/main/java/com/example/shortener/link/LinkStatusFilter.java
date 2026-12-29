package com.example.shortener.link;

enum LinkStatusFilter {
	ALL("all"), ACTIVE("active"), EXPIRING_SOON("expiring-soon"), EXPIRED("expired");

	private final String parameter;

	LinkStatusFilter(String parameter) {
		this.parameter = parameter;
	}

	String parameter() {
		return parameter;
	}

	static LinkStatusFilter parse(String status) {
		if (status == null) return ALL;
		for (var filter : values()) {
			if (filter.parameter.equals(status)) return filter;
		}
		throw new Invalid();
	}

	static final class Invalid extends RuntimeException {}
}
