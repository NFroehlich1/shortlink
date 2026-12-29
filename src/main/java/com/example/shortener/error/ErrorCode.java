package com.example.shortener.error;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;

/** The enum names are part of the public API. */
public enum ErrorCode {
	INVALID_URL(HttpStatus.BAD_REQUEST),
	INVALID_EXPIRY(HttpStatus.BAD_REQUEST),
	INVALID_LINK_STATUS(HttpStatus.BAD_REQUEST),
	INVALID_CODE(HttpStatus.BAD_REQUEST),
	DUPLICATE_CODE(HttpStatus.CONFLICT),
	INVALID_TITLE(HttpStatus.BAD_REQUEST),
	DUPLICATE_TITLE(HttpStatus.CONFLICT),
	DUPLICATE_URL(HttpStatus.CONFLICT),
	INVALID_HOST(HttpStatus.BAD_REQUEST),
	HOST_TOO_LONG(HttpStatus.BAD_REQUEST),
	DOMAIN_LABEL_TOO_LONG(HttpStatus.BAD_REQUEST),
	INVALID_PORT(HttpStatus.BAD_REQUEST),
	INVALID_SCHEME(HttpStatus.BAD_REQUEST),
	INVALID_USER_INFO(HttpStatus.BAD_REQUEST),
	URL_TOO_LONG(HttpStatus.BAD_REQUEST),
	ENCODED_URL_TOO_LONG(HttpStatus.BAD_REQUEST),
	SIGN_IN_REQUIRED(HttpStatus.UNAUTHORIZED),
	LINK_NOT_FOUND(HttpStatus.NOT_FOUND),
	RATE_LIMIT_EXCEEDED(HttpStatus.TOO_MANY_REQUESTS),
	DATABASE_UNAVAILABLE(HttpStatus.SERVICE_UNAVAILABLE),
	CODE_GENERATION_FAILED(HttpStatus.INTERNAL_SERVER_ERROR),
	INTERNAL_ERROR(HttpStatus.INTERNAL_SERVER_ERROR);

	private final HttpStatus status;

	ErrorCode(HttpStatus status) {
		this.status = status;
	}

	public ProblemDetail problem(HttpServletRequest request, String detail) {
		request.setAttribute(ErrorCode.class.getName(), this);
		var problem = ProblemDetail.forStatusAndDetail(status, detail);
		problem.setProperty("errorCode", name());
		if (this == ENCODED_URL_TOO_LONG) {
			problem.setProperty("code", "target_url_too_long"); // Older browser clients.
		}
		return problem;
	}
}
