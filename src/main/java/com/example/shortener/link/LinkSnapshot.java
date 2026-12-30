package com.example.shortener.link;

import java.time.Instant;
import java.util.List;

record LinkSnapshot(List<ShortLink> links, Instant checkedAt) {
	LinkSnapshot {
		links = List.copyOf(links);
	}
}
