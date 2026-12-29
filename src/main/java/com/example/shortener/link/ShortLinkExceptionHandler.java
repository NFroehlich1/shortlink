package com.example.shortener.link;

import java.text.NumberFormat;
import java.util.Arrays;
import java.util.Locale;
import java.util.UUID;

import com.example.shortener.config.ShortenerProperties;
import com.example.shortener.config.WebPort;
import com.example.shortener.error.ErrorCode;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.dao.TransientDataAccessResourceException;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice(assignableTypes = ShortLinkController.class)
public class ShortLinkExceptionHandler {

	private static final Logger log = LoggerFactory.getLogger(ShortLinkExceptionHandler.class);
	private final ShortenerProperties properties;

	public ShortLinkExceptionHandler(ShortenerProperties properties) {
		this.properties = properties;
	}

	@ExceptionHandler(TargetUrlValidator.InvalidTargetUrlException.class)
	public ProblemDetail invalidTarget(TargetUrlValidator.InvalidTargetUrlException error, HttpServletRequest request) {
		var problem = describeTargetError(error, request);
		// Report positions and lengths without exposing a submitted URL.
		if (error.index >= 0) problem.setProperty("position", error.index + 1);
		if (error.maxLength > 0) {
			problem.setProperty("actualLength", error.actualLength);
			problem.setProperty("maxLength", error.maxLength);
		}
		return problem;
	}

	private ProblemDetail describeTargetError(TargetUrlValidator.InvalidTargetUrlException error, HttpServletRequest request) {
		return switch (error.reason) {
			case INVALID_CONTENT -> ErrorCode.INVALID_URL.problem(request, "Invalid request content.");
			case INVALID_URL -> ErrorCode.INVALID_URL.problem(request, "The target URL is malformed.");
			case INVALID_HOST -> ErrorCode.INVALID_HOST.problem(request, "Enter a valid host name or IP address.");
			case HOST_TOO_LONG -> ErrorCode.HOST_TOO_LONG.problem(request,
					"The host name exceeds " + formattedLimit(error.maxLength) + " characters.");
			case DOMAIN_LABEL_TOO_LONG -> ErrorCode.DOMAIN_LABEL_TOO_LONG.problem(request,
					"A domain label exceeds " + formattedLimit(error.maxLength) + " characters.");
			case INVALID_PORT -> ErrorCode.INVALID_PORT.problem(request,
					"The port must be a number from 1 to " + WebPort.MAX_VALUE + ".");
			case INVALID_SCHEME -> ErrorCode.INVALID_SCHEME.problem(request, "Use a URL starting with https:// or http://.");
			case INVALID_USER_INFO -> ErrorCode.INVALID_USER_INFO.problem(request, "Remove any user information from the URL.");
			case TOO_LONG -> ErrorCode.URL_TOO_LONG.problem(request,
					"The target URL exceeds " + formattedLimit(error.maxLength) + " characters.");
			case ENCODED_TOO_LONG -> ErrorCode.ENCODED_URL_TOO_LONG.problem(request,
					"The encoded target URL exceeds " + formattedLimit(error.maxLength) + " bytes.");
		};
	}

	private static String formattedLimit(int limit) {
		return NumberFormat.getIntegerInstance(Locale.US).format(limit);
	}

	@ExceptionHandler(ShortLinkService.LinkNotFoundException.class)
	public ResponseEntity<ProblemDetail> notFound(HttpServletRequest request) {
		return noStore(ErrorCode.LINK_NOT_FOUND.problem(request, "Short link not found."));
	}

	@ExceptionHandler(LinkStatusFilter.Invalid.class)
	public ResponseEntity<ProblemDetail> invalidLinkStatus(HttpServletRequest request) {
		var options = Arrays.stream(LinkStatusFilter.values()).map(LinkStatusFilter::parameter).toList();
		String detail = "Choose one of " + String.join(", ", options) + ".";
		return noStore(ErrorCode.INVALID_LINK_STATUS.problem(request, detail));
	}

	@ExceptionHandler(LinkLifetime.Invalid.class)
	public ResponseEntity<ProblemDetail> invalidExpiry(HttpServletRequest request) {
		String detail = "Choose a duration from 1 minute to " + LinkLifetime.MAX_DAYS + " days, or never.";
		return noStore(ErrorCode.INVALID_EXPIRY.problem(request, detail));
	}

	@ExceptionHandler(ShortCode.Invalid.class)
	public ResponseEntity<ProblemDetail> invalidCode(ShortCode.Invalid error, HttpServletRequest request) {
		var problem = ErrorCode.INVALID_CODE.problem(request, error.getMessage());
		if (error.index >= 0) problem.setProperty("position", error.index + 1);
		return noStore(problem);
	}

	@ExceptionHandler(ShortCode.Taken.class)
	public ResponseEntity<ProblemDetail> duplicateCode(ShortCode.Taken error, HttpServletRequest request) {
		if (error.expiredAt != null) {
			var problem = ErrorCode.DUPLICATE_CODE.problem(request, "This link has expired. You can renew it.");
			problem.setProperty("expiredAt", error.expiredAt);
			return noStore(problem);
		}
		return noStore(ErrorCode.DUPLICATE_CODE.problem(request, "This alias is already taken. Choose another one."));
	}

	@ExceptionHandler(ShortLinkController.SignInRequired.class)
	public ResponseEntity<Void> signInRequired() {
		return ResponseEntity.status(HttpStatus.UNAUTHORIZED).cacheControl(CacheControl.noStore()).build();
	}

	@ExceptionHandler(LinkTitle.Invalid.class)
	public ResponseEntity<ProblemDetail> invalidTitle(HttpServletRequest request) {
		String detail = "Use a single line of up to " + LinkTitle.MAX_CODE_POINTS + " characters.";
		return noStore(ErrorCode.INVALID_TITLE.problem(request, detail));
	}

	@ExceptionHandler(LinkTitle.Duplicate.class)
	public ResponseEntity<ProblemDetail> duplicateTitle(HttpServletRequest request) {
		return noStore(ErrorCode.DUPLICATE_TITLE.problem(request, "You already have a link with this title."));
	}

	@ExceptionHandler(ShortLink.DuplicateTarget.class)
	public ResponseEntity<ProblemDetail> duplicateTarget(ShortLink.DuplicateTarget existing, HttpServletRequest request) {
		var problem = ErrorCode.DUPLICATE_URL.problem(request, "You have already created a shortened link for this URL.");
		String code = existing.code.value();
		problem.setProperty("code", code);
		problem.setProperty("shortUrl", properties.shortUrl(code));
		problem.setProperty("expiresAt", existing.expiresAt);
		return noStore(problem);
	}

	@ExceptionHandler(RuntimeException.class)
	public ResponseEntity<ProblemDetail> internalError(RuntimeException error, HttpServletRequest request) {
		var code = switch (error) {
			case ShortLinkService.CodeGenerationException _ -> ErrorCode.CODE_GENERATION_FAILED;
			case DataAccessResourceFailureException _, TransientDataAccessResourceException _, QueryTimeoutException _ ->
					ErrorCode.DATABASE_UNAVAILABLE;
			default -> ErrorCode.INTERNAL_ERROR;
		};
		UUID errorId = UUID.randomUUID();
		log.error("Short link operation failed id={} code={} type={}", errorId, code, error.getClass().getSimpleName());
		var problem = code.problem(request, "The request could not be completed.");
		problem.setProperty("errorId", errorId);
		return noStore(problem);
	}

	private static ResponseEntity<ProblemDetail> noStore(ProblemDetail problem) {
		return ResponseEntity.status(problem.getStatus()).cacheControl(CacheControl.noStore()).body(problem);
	}
}
