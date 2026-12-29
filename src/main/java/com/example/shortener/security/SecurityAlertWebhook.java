package com.example.shortener.security;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

import com.example.shortener.config.WebPort;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
final class SecurityAlertWebhook implements AutoCloseable {
	private static final Logger log = LoggerFactory.getLogger(SecurityAlertWebhook.class);
	private static final Duration TIMEOUT = Duration.ofSeconds(2);

	private final URI destination;
	private final HttpClient client;
	private final ObjectMapper json;

	SecurityAlertWebhook(@Value("${app.security-alert-webhook:}") String address, ObjectMapper json) {
		this.json = json;
		this.destination = address.isEmpty() ? null : validateDestination(address);
		this.client = destination == null ? null : HttpClient.newBuilder()
				.connectTimeout(TIMEOUT).followRedirects(HttpClient.Redirect.NEVER).build();
	}

	private static URI validateDestination(String address) {
		try {
			URI uri = URI.create(address);
			boolean secure = "https".equalsIgnoreCase(uri.getScheme());
			boolean local = "http".equalsIgnoreCase(uri.getScheme()) && "127.0.0.1".equals(uri.getHost());
			if ((secure || local) && uri.getHost() != null && WebPort.isValidOrAbsent(uri.getPort())
					&& uri.getUserInfo() == null && uri.getFragment() == null) return uri;
		} catch (IllegalArgumentException ignored) {
			// URI parser diagnostics may include a secret webhook path.
		}
		throw new IllegalArgumentException("Use HTTPS or HTTP on 127.0.0.1 for app.security-alert-webhook");
	}

	boolean deliver(SecurityAlerts.Notice notice) {
		if (destination == null) return true;
		var request = HttpRequest.newBuilder(destination).timeout(TIMEOUT)
				.header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(notice))).build();
		try {
			var response = client.send(request, HttpResponse.BodyHandlers.discarding());
			int status = response.statusCode();
			if (status >= 200 && status < 300) return true;
			log.error("Security alert {} rejected with HTTP {}", notice.signal(), status);
		} catch (IOException failure) {
			log.error("Security alert {} delivery failed ({})", notice.signal(), failure.getClass().getSimpleName());
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
		}
		return false;
	}

	@Override
	public void close() {
		if (client != null) client.close();
	}
}
