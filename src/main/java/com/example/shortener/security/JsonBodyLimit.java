package com.example.shortener.security;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Type;

import org.springframework.core.MethodParameter;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpInputMessage;
import org.springframework.http.HttpStatus;
import org.springframework.http.converter.HttpMessageConverter;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.RequestBodyAdviceAdapter;

@ControllerAdvice
final class JsonBodyLimit extends RequestBodyAdviceAdapter {
	static final int MAX_BYTES = 16 * 1024;
	static final String ERROR_MESSAGE = "Request body is too large.";

	@Override
	public boolean supports(MethodParameter parameter, Type type, Class<? extends HttpMessageConverter<?>> converter) {
		return true;
	}

	@Override
	public HttpInputMessage beforeBodyRead(HttpInputMessage input, MethodParameter parameter, Type type,
			Class<? extends HttpMessageConverter<?>> converter) throws IOException {
		// Count actual bytes before JSON parsing, including requests without a Content-Length.
		byte[] body = input.getBody().readNBytes(MAX_BYTES + 1);
		if (body.length > MAX_BYTES) {
			throw new ResponseStatusException(HttpStatus.CONTENT_TOO_LARGE, ERROR_MESSAGE);
		}
		return new HttpInputMessage() {
			@Override
			public HttpHeaders getHeaders() {
				return input.getHeaders();
			}

			@Override
			public InputStream getBody() {
				return new ByteArrayInputStream(body);
			}
		};
	}
}
