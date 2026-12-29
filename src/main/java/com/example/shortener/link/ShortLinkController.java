package com.example.shortener.link;

import java.net.URI;
import java.util.List;
import java.util.UUID;

import com.example.shortener.config.ApiRoutes;
import com.example.shortener.config.ShortenerProperties;
import com.example.shortener.security.UserSession;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ShortLinkController {

	private static final int PAGE_SIZE = 20;
	private final ShortLinkService service;
	private final ShortenerProperties properties;

	public ShortLinkController(ShortLinkService service, ShortenerProperties properties) {
		this.service = service;
		this.properties = properties;
	}

	@PostMapping(value = ApiRoutes.LINKS, consumes = MediaType.APPLICATION_JSON_VALUE)
	public ResponseEntity<ShortLinkResponse> create(HttpServletRequest request, @RequestBody CreateShortLinkRequest body) {
		ShortLink link = service.create(body, requireOwner(request));
		URI shortUrl = properties.shortUrl(link.code().value());
		var response = ShortLinkResponse.from(link, shortUrl);
		return ResponseEntity.created(shortUrl).cacheControl(CacheControl.noStore()).body(response);
	}

	@GetMapping(ApiRoutes.REDIRECT)
	public ResponseEntity<Void> redirect(@PathVariable String code) {
		URI targetUrl = service.resolve(code);
		return ResponseEntity.status(HttpStatus.FOUND)
				.location(targetUrl)
				.cacheControl(CacheControl.noStore())
				.build();
	}

	record PublicLinkSettings(URI publicBaseUrl, int linkPageSize, long expiringSoonDays) {}

	@GetMapping(ApiRoutes.CONFIG)
	PublicLinkSettings config() {
		return new PublicLinkSettings(properties.publicBaseUrl(), PAGE_SIZE, LinkStatusFilter.EXPIRING_SOON_WINDOW.toDays());
	}

	record LinkPage(List<ShortLinkResponse> links, String next, long serverTimeMillis) {
		static LinkPage from(LinkSnapshot snapshot) {
			var rows = snapshot.links();
			boolean hasMore = rows.size() > PAGE_SIZE;
			var links = rows.stream().limit(PAGE_SIZE).map(ShortLinkResponse::from).toList();
			String next = hasMore ? links.getLast().code() : null;
			return new LinkPage(links, next, snapshot.checkedAt().toEpochMilli());
		}
	}

	/**
	 * Lists the signed-in owner's undeleted links, newest first. Each page evaluates
	 * status at its own database time, returned as serverTimeMillis (Unix milliseconds).
	 * Active includes permanent links and the expiring-soon subset, whose deadlines
	 * are strictly in the future and at most 168 hours away. Expired includes the
	 * exact deadline. Pass next as the exclusive before cursor with the same filter.
	 * Restart without before to see newly matching links above the cursor.
	 */
	@GetMapping(ApiRoutes.LINKS)
	ResponseEntity<LinkPage> listRecentLinks(HttpServletRequest request,
			@RequestParam(defaultValue = "") String before, @RequestParam(required = false) String status) {
		UUID owner = requireOwner(request);
		var filter = LinkStatusFilter.parse(status);
		// The extra row tells us whether another page exists.
		var rows = service.listRecentLinks(owner, filter, before, PAGE_SIZE + 1);
		return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(LinkPage.from(rows));
	}

	record CodeCheck(String customCode) {}

	@PostMapping(value = ApiRoutes.CHECK_CODE, consumes = MediaType.APPLICATION_JSON_VALUE)
	ResponseEntity<Void> checkCodeAvailability(HttpServletRequest request, @RequestBody CodeCheck body) {
		requireOwner(request);
		service.checkCodeAvailability(body.customCode());
		return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
	}

	record TitleCheck(String title, String excludeCode) {}

	@PostMapping(value = ApiRoutes.CHECK_TITLE, consumes = MediaType.APPLICATION_JSON_VALUE)
	ResponseEntity<Void> checkTitleAvailability(HttpServletRequest request, @RequestBody TitleCheck body) {
		service.checkTitleAvailability(requireOwner(request), body.title(), body.excludeCode());
		return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
	}

	record TitleRequest(String title) {}

	@PutMapping(value = ApiRoutes.LINK_TITLE, consumes = MediaType.APPLICATION_JSON_VALUE)
	ResponseEntity<ShortLinkResponse> updateTitle(HttpServletRequest request, @PathVariable String code,
			@RequestBody TitleRequest body) {
		ShortLink updated = service.updateTitle(requireOwner(request), code, body.title());
		return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(ShortLinkResponse.from(updated));
	}

	record ExpiryRequest(String validFor) {}

	@PutMapping(value = ApiRoutes.LINK_EXPIRY, consumes = MediaType.APPLICATION_JSON_VALUE)
	ResponseEntity<ShortLinkResponse> updateExpiry(HttpServletRequest request, @PathVariable String code,
			@RequestBody ExpiryRequest body) {
		ShortLink updated = service.updateExpiry(requireOwner(request), code, body.validFor());
		return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(ShortLinkResponse.from(updated));
	}

	@DeleteMapping(ApiRoutes.LINK)
	ResponseEntity<Void> delete(HttpServletRequest request, @PathVariable String code) {
		service.delete(requireOwner(request), code);
		return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
	}

	@GetMapping(value = ApiRoutes.LINK_QR, produces = MediaType.IMAGE_PNG_VALUE)
	ResponseEntity<byte[]> getQrCode(HttpServletRequest request, @PathVariable String code) {
		ShortCode activeCode = service.requireActiveCode(requireOwner(request), code);
		URI shortUrl = properties.shortUrl(activeCode.value());
		byte[] image = ShortLinkQr.png(shortUrl);
		return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.IMAGE_PNG).body(image);
	}

	static final class SignInRequired extends RuntimeException {}

	private static UUID requireOwner(HttpServletRequest request) {
		UUID owner = UserSession.owner(request);
		if (owner == null) throw new SignInRequired();
		return owner;
	}
}
