package com.example.shortener.link;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class TargetUrlValidatorTest {

	private final TargetUrlValidator validator = new TargetUrlValidator();

	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = {" ", "/relative", "//example.com", "https:///path", "https://bad host",
			"ftp://example.com", "javascript:alert(1)", "https://user:pass@example.com",
			"https://example.com:", "https://example.com:0/", "https://example.com:65536/"})
	void rejectsInvalidTargets(String value) {
		assertThatThrownBy(() -> validator.validate(value)).isInstanceOf(TargetUrlValidator.InvalidTargetUrlException.class);
	}

	@Test
	void limitsEachDomainLabel() {
		String label = "x".repeat(63);
		String target = "https://sub." + label + ".example:443/münchen";
		assertThat(validator.validate(target).getHost()).isEqualTo("sub." + label + ".example");
		assertThatThrownBy(() -> validator.validate("https://sub." + label + "x.example"), "Reject 64-byte label")
				.isInstanceOfSatisfying(TargetUrlValidator.InvalidTargetUrlException.class,
						e -> assertThat(e.reason).isEqualTo(TargetUrlValidator.Reason.DOMAIN_LABEL_TOO_LONG));
	}

	@Test
	void limitsHostExcludingTheRootDotAndPort() {
		String host = ("a".repeat(63) + ".").repeat(3) + "b".repeat(61);
		assertThat(host).hasSize(253);
		for (String suffix : new String[]{"", "."}) {
			String target = "https://" + host + suffix + ":65535/path?value=@host:123#end";
			assertThat(validator.validate(target).toString()).isEqualTo(target);
			String oversizedHost = "https://" + host + "b" + suffix;
			assertThatThrownBy(() -> validator.validate(oversizedHost), "Reject 254-byte host")
					.isInstanceOfSatisfying(TargetUrlValidator.InvalidTargetUrlException.class,
							e -> assertThat(e.reason).isEqualTo(TargetUrlValidator.Reason.HOST_TOO_LONG));
		}
	}

	@Test
	void numericHostMustFitAnIpv4Address() {
		String largest = "https://4294967295/";
		assertThat(validator.validate(largest).toString()).isEqualTo(largest);
		assertThatThrownBy(() -> validator.validate("https://4294967296/"), "Reject IPv4 overflow")
				.isInstanceOfSatisfying(TargetUrlValidator.InvalidTargetUrlException.class,
						error -> assertThat(error.reason).isEqualTo(TargetUrlValidator.Reason.INVALID_HOST));
	}

	@Test
	void rejectsAnIpv6ZoneAtThePercentSign() {
		String target = "http://[fe80::1%25en0]/course";
		assertThatThrownBy(() -> validator.validate(target), "Reject scoped IPv6")
				.isInstanceOfSatisfying(TargetUrlValidator.InvalidTargetUrlException.class, error -> {
					assertThat(error.reason).isEqualTo(TargetUrlValidator.Reason.INVALID_HOST);
					assertThat(error.index).isEqualTo(target.indexOf('%'));
				});
	}

	@ParameterizedTest
	@ValueSource(strings = {"https://123.example/", "https://localhost:8080/a", "https://127.0.0.1:1/", "http://[::1]/",
			"https://[2001:db8::1]:65535/a", "https://xn--mnchen-3ya.example/", "https://example.com/@user:pass"})
	void preservesValidHosts(String target) {
		assertThat(validator.validate(target).toString()).isEqualTo(target);
	}

	@ParameterizedTest
	@CsvSource({
			"https://1234567890123/page, INVALID_HOST",
			"https://0x100000000/, INVALID_HOST", "https://08.09.10.11/, INVALID_HOST",
			"https://bad host.com, INVALID_HOST", "https://, INVALID_HOST", "https://a..b, INVALID_HOST",
			"https://bad_host:443, INVALID_HOST", "https://[bad]/, INVALID_HOST", "https://:80/, INVALID_HOST",
			"https://a:xyz, INVALID_PORT", "https://a:, INVALID_PORT", "https://a:0/, INVALID_PORT",
			"https://a:999999999999, INVALID_PORT", "https://[::1]:abc/, INVALID_PORT", "https://[::1]:65536, INVALID_PORT",
			"https://@example.com, INVALID_USER_INFO", "https://user:pass@a/, INVALID_USER_INFO",
			"ftp://example.org, INVALID_SCHEME", "example.org, INVALID_SCHEME", "https://a/bad path, INVALID_URL"
	})
	void classifiesInvalidParts(String target, TargetUrlValidator.Reason reason) {
		assertThatThrownBy(() -> validator.validate(target))
				.isInstanceOfSatisfying(TargetUrlValidator.InvalidTargetUrlException.class,
						e -> assertThat(e.reason).isEqualTo(reason));
	}

	@ParameterizedTest
	@CsvSource({
			"https://bad_host:443, INVALID_HOST, 12", "https://a..b, INVALID_HOST, 11",
			"https://[::1]:12a, INVALID_PORT, 17", "https://example.org:, INVALID_PORT, 20",
			"https://example.org:65536, INVALID_PORT, 21", "https://[::1, INVALID_HOST, 13",
			"https://a/🙂%xx, INVALID_URL, 13", "https://a/path#part#extra, INVALID_URL, 20"
	})
	void locatesInvalidCharacters(String target, TargetUrlValidator.Reason reason, int position) {
		assertThatThrownBy(() -> validator.validate(target))
				.isInstanceOfSatisfying(TargetUrlValidator.InvalidTargetUrlException.class, error -> {
					assertThat(error.reason).isEqualTo(reason);
					assertThat(error.index + 1).isEqualTo(position);
				});
	}

	@Test
	void keepsExistingEscapesAndEncodesUnicode() {
		assertThat(validator.validate("HTTPS://example.com:65535/ä%2Fb?q=1#x").toString())
				.isEqualTo("HTTPS://example.com:65535/%C3%A4%2Fb?q=1#x");
	}

	@Test
	void limitsTheEncodedLocationWithoutDoubleEncodingEscapes() {
		String target = "https://example.com/" + "界".repeat(452) + "%2Fhello";
		assertThat(validator.validate(target).toASCIIString()).hasSize(4096).endsWith("%2Fhello");
		assertThatThrownBy(() -> validator.validate(target + "x"), "Reject 4,097 encoded bytes")
				.isInstanceOf(TargetUrlValidator.InvalidTargetUrlException.class);
	}

	@Test
	void enforcesTheLengthLimitBeforeEncoding() {
		String prefix = "http://example.com/";
		String target = prefix + "x".repeat(2048 - prefix.length());
		assertThat(validator.validate(target).toString()).isEqualTo(target);
		assertThatThrownBy(() -> validator.validate(target + "x"), "Reject 2,049 characters")
				.isInstanceOf(TargetUrlValidator.InvalidTargetUrlException.class);
	}
}
