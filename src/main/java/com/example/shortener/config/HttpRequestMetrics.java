package com.example.shortener.config;

import java.util.List;
import java.util.stream.Stream;

import com.example.shortener.error.ErrorCode;
import io.micrometer.common.KeyValue;
import io.micrometer.common.KeyValues;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.PathContainer;
import org.springframework.http.server.observation.DefaultServerRequestObservationConvention;
import org.springframework.http.server.observation.ServerRequestObservationContext;
import org.springframework.stereotype.Component;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;

@Component
final class HttpRequestMetrics extends DefaultServerRequestObservationConvention {
	// An early rejection has no MVC handler. Only use known route templates as labels.
	private static final List<PathPattern> API_ROUTES =
			Stream.concat(Stream.of(ApiRoutes.SESSION), ApiRoutes.LINK_OPERATIONS.stream())
					.map(PathPatternParser.defaultInstance::parse).toList();

	@Override
	public KeyValues getLowCardinalityKeyValues(ServerRequestObservationContext context) {
		var request = context.getCarrier();
		var error = request == null ? null : request.getAttribute(ErrorCode.class.getName());
		return super.getLowCardinalityKeyValues(context)
				.and(MetricNames.ERROR_CODE_TAG, error instanceof ErrorCode code ? code.name() : MetricNames.NO_ERROR_CODE);
	}

	@Override
	protected KeyValue uri(ServerRequestObservationContext context) {
		var request = context.getCarrier();
		var response = context.getResponse();
		if (context.getPathPattern() != null || request == null || response == null) return super.uri(context);

		String uri = request.getRequestURI();
		boolean rejected = response.getStatus() >= HttpStatus.BAD_REQUEST.value();
		if (!rejected || !uri.startsWith(ApiRoutes.API_PREFIX)) return super.uri(context);

		var path = PathContainer.parsePath(uri);
		for (var route : API_ROUTES) {
			if (route.matches(path)) return KeyValue.of("uri", route.getPatternString());
		}
		return super.uri(context);
	}

	@Override
	public KeyValues getHighCardinalityKeyValues(ServerRequestObservationContext context) {
		// Short codes and OAuth callback parameters must stay out of telemetry.
		return KeyValues.empty();
	}
}
