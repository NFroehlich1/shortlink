package com.example.shortener.security;

import java.util.UUID;

import com.example.shortener.config.ApiRoutes;
import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping(ApiRoutes.SESSION)
final class SessionController {
	private final boolean googleEnabled;
	private final OwnerRepository owners;

	SessionController(ObjectProvider<ClientRegistrationRepository> clients, OwnerRepository owners) {
		googleEnabled = clients.getIfAvailable() != null;
		this.owners = owners;
	}

	record Status(long remainingSeconds, @JsonInclude(JsonInclude.Include.NON_DEFAULT) boolean google,
			@JsonInclude(JsonInclude.Include.NON_DEFAULT) boolean signedIn,
			@JsonInclude(JsonInclude.Include.NON_NULL) OwnerRepository.Role role,
			@JsonInclude(JsonInclude.Include.NON_NULL) UUID viewId) {}

	@GetMapping
	ResponseEntity<Status> status(HttpServletRequest request) {
		var session = UserSession.current(request);
		boolean signedIn = session.owner() != null;
		var role = signedIn ? owners.role(session.owner()) : null;
		var status = new Status(session.remainingSeconds(), googleEnabled, signedIn, role, session.viewId());
		return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(status);
	}

	@DeleteMapping
	ResponseEntity<Void> signOut(HttpServletRequest request) {
		if (!UserSession.trusted(request)) return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
		UserSession.end(request);
		var config = request.getServletContext().getSessionCookieConfig();
		var expired = ResponseCookie.from(config.getName(), "").path(config.getPath())
				.secure(true).httpOnly(true).sameSite("Strict").maxAge(0).build();
		return ResponseEntity.noContent().cacheControl(CacheControl.noStore())
				.header(HttpHeaders.SET_COOKIE, expired.toString()).build();
	}
}
