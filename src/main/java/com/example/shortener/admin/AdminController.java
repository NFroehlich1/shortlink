package com.example.shortener.admin;

import com.example.shortener.config.ApiRoutes;
import com.example.shortener.security.UserSession;
import com.example.shortener.security.OwnerRepository;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.dao.DataAccessException;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class AdminController {
	private final OwnerRepository owners;
	private final AdminService service;

	AdminController(OwnerRepository owners, AdminService service) {
		this.owners = owners;
		this.service = service;
	}

	@GetMapping(ApiRoutes.ADMIN_OVERVIEW)
	ResponseEntity<AdminService.Overview> overview(HttpServletRequest request) {
		var owner = UserSession.owner(request);
		if (owner == null) return denied(HttpStatus.UNAUTHORIZED);
		try {
			if (owners.role(owner) != OwnerRepository.Role.ADMIN) return denied(HttpStatus.FORBIDDEN);
			return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.getOverview());
		} catch (DataAccessException unavailable) {
			// Fail closed if the role or link statistics cannot be read.
			return denied(HttpStatus.SERVICE_UNAVAILABLE);
		}
	}

	private static ResponseEntity<AdminService.Overview> denied(HttpStatus status) {
		return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).build();
	}
}
