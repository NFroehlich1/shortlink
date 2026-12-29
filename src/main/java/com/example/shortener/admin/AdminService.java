package com.example.shortener.admin;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import org.springframework.stereotype.Service;

@Service
class AdminService {
	private final AdminRepository repository;
	private final RequestStatistics requestStatistics;
	private final SystemMetrics systemMetrics;

	AdminService(AdminRepository repository, RequestStatistics requestStatistics, SystemMetrics systemMetrics) {
		this.repository = repository;
		this.requestStatistics = requestStatistics;
		this.systemMetrics = systemMetrics;
	}

	record Overview(LinkStatistics links, @JsonUnwrapped RequestStatistics.Snapshot requests,
			SystemMetrics.Snapshot system) {}

	Overview getOverview() {
		var links = repository.getLinkStatistics();
		var requests = requestStatistics.collect();
		var system = systemMetrics.collect();

		return new Overview(links, requests, system);
	}
}
