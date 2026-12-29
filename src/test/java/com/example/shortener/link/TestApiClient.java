package com.example.shortener.link;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/** Sends requests to a single test server and leaves redirects and cookies visible to the test. */
final class TestApiClient implements AutoCloseable {
	// Keep the expected HTTP contract independent of the production filter.
	static final int MAX_BODY_BYTES = 16 * 1024;
	static final int REJECTED_REQUEST_QUOTA = 10;
	private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);

	private final HttpClient http = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build();
	private final String origin;
	private String sessionCookie = "";

	TestApiClient(int port) {
		this("127.0.0.1", port);
	}

	TestApiClient(String host, int port) {
		origin = "http://" + host + ":" + port;
	}

	String url(String path) {
		return origin + path;
	}

	HttpRequest.Builder request(String path) {
		return HttpRequest.newBuilder(URI.create(url(path))).timeout(REQUEST_TIMEOUT);
	}

	HttpRequest.Builder browserRequest(String path, String cookie) {
		var request = request(path).header("Sec-Fetch-Site", "same-origin");
		return cookie.isEmpty() ? request : request.header("Cookie", cookie);
	}

	HttpResponse<String> send(HttpRequest request) throws IOException, InterruptedException {
		return http.send(request, HttpResponse.BodyHandlers.ofString());
	}

	HttpResponse<String> get(String path) throws IOException, InterruptedException {
		return send(request(path).GET().build());
	}

	HttpResponse<String> get(String path, String cookie) throws IOException, InterruptedException {
		return send(browserRequest(path, cookie).GET().build());
	}

	HttpResponse<byte[]> getBytes(String path, String cookie) throws IOException, InterruptedException {
		return http.send(browserRequest(path, cookie).GET().build(), HttpResponse.BodyHandlers.ofByteArray());
	}

	HttpResponse<String> writeJson(String path, String method, String cookie, String body)
			throws IOException, InterruptedException {
		return send(browserRequest(path, cookie).header("Content-Type", "application/json")
				.method(method, HttpRequest.BodyPublishers.ofString(body)).build());
	}

	void useSession(String cookie) {
		sessionCookie = cookie;
	}

	HttpResponse<String> createLink(String body) throws IOException, InterruptedException {
		return createLink(HttpRequest.BodyPublishers.ofString(body));
	}

	HttpResponse<String> createLink(HttpRequest.BodyPublisher body) throws IOException, InterruptedException {
		return send(browserRequest("/api/links", sessionCookie).header("Content-Type", "application/json")
				.POST(body).build());
	}

	static String linkRequestOfSize(String targetUrl, int bytes) {
		String json = "{\"targetUrl\":\"%s\"}".formatted(targetUrl);
		int jsonBytes = json.getBytes(StandardCharsets.UTF_8).length;
		return json + " ".repeat(bytes - jsonBytes);
	}

	@Override
	public void close() {
		http.close();
	}
}
