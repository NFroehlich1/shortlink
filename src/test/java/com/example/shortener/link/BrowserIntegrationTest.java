package com.example.shortener.link;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.test.context.TestPropertySource;

import static org.assertj.core.api.Assertions.assertThat;

@EnabledIfEnvironmentVariable(named = "SHORTENER_BROWSER", matches = ".+")
@TestPropertySource(properties = {"app.public-base-url=https://Short.Example:443/", "test.browser.creator=true"})
class BrowserIntegrationTest extends GoogleLoginTestSupport {
	@Test
	void signsInCreatesSignsOutAndRedirects(@TempDir Path dir) throws Exception {
		String dom = runChrome(api.url("/oauth2/authorization/google"), dir);
		var result = Pattern.compile("data-passed=\"(/r/[A-Za-z0-9]{8})\"").matcher(dom);
		String pageStatus = dom.substring(0, Math.min(dom.length(), 300));
		assertThat(result.find()).as("Browser checks: %s", pageStatus).isTrue();
		var redirect = api.get(result.group(1));
		assertThat(redirect.statusCode()).isEqualTo(302);
		assertThat(redirect.headers().firstValue("Location")).contains("https://example.org/article?q=one#intro");
	}

	static String runChrome(String url, Path dir) throws Exception {
		Path output = dir.resolve("dom.html");
		Process browser = new ProcessBuilder(System.getenv("SHORTENER_BROWSER"), "--headless",
				"--window-size=390,844", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
				"--user-data-dir=" + dir.resolve("profile"), "--virtual-time-budget=5000", "--dump-dom",
				url).redirectOutput(output.toFile()).redirectError(dir.resolve("chrome.log").toFile()).start();
		try {
			assertThat(browser.waitFor(25, TimeUnit.SECONDS)).as("browser completed").isTrue();
			assertThat(browser.exitValue()).isZero();
		} finally {
			if (browser.isAlive()) browser.destroyForcibly();
		}
		return Files.readString(output);
	}
}
