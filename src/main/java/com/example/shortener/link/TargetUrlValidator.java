package com.example.shortener.link;

import java.net.Inet4Address;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.regex.Pattern;

import com.example.shortener.config.WebPort;
import org.springframework.stereotype.Component;

@Component
public class TargetUrlValidator {

	private static final String SCHEME_SEPARATOR = "://";
	static final int MAX_LENGTH = 2048;
	// Leave room for the status line and other headers alongside Location.
	private static final int MAX_ENCODED_LENGTH = 4096;
	private static final int MAX_HOST_LENGTH = 253;
	private static final int MAX_LABEL_LENGTH = 63;
	private static final Pattern NUMERIC_HOST = Pattern.compile("[0-9.]+|0[xX][0-9a-fA-F]*");

	public URI validate(String value) {
		if (value != null && value.length() > MAX_LENGTH) {
			throw new InvalidTargetUrlException(Reason.TOO_LONG, MAX_LENGTH, value.length(), MAX_LENGTH);
		}
		if (value == null || value.isBlank()) {
			throw new InvalidTargetUrlException(Reason.INVALID_CONTENT, -1);
		}
		if (!startsWithScheme(value, "https") && !startsWithScheme(value, "http")) {
			throw new InvalidTargetUrlException(Reason.INVALID_SCHEME, 0);
		}

		URI target;
		try {
			// Request a precise syntax index even when URI accepts the authority as opaque text.
			target = new URI(value).parseServerAuthority();
		} catch (URISyntaxException e) {
			throw syntaxError(value, e.getIndex());
		}

		validateAuthority(target);
		String encoded = target.toASCIIString();
		if (encoded.length() > MAX_ENCODED_LENGTH) {
			throw new InvalidTargetUrlException(Reason.ENCODED_TOO_LONG, -1, encoded.length(), MAX_ENCODED_LENGTH);
		}
		return URI.create(encoded);
	}

	private static boolean startsWithScheme(String value, String scheme) {
		String prefix = scheme + SCHEME_SEPARATOR;
		return value.regionMatches(true, 0, prefix, 0, prefix.length());
	}

	private static void validateAuthority(URI target) {
		int hostStart = target.getScheme().length() + SCHEME_SEPARATOR.length();
		String host = target.getHost();
		if (host == null) throw new InvalidTargetUrlException(Reason.INVALID_HOST, hostStart);

		String userInfo = target.getRawUserInfo();
		if (userInfo != null) {
			throw new InvalidTargetUrlException(Reason.INVALID_USER_INFO, hostStart + userInfo.length());
		}

		int portSeparator = hostStart + host.length();
		if (target.getRawAuthority().endsWith(":")) {
			throw new InvalidTargetUrlException(Reason.INVALID_PORT, portSeparator);
		}
		int port = target.getPort();
		if (!WebPort.isValidOrAbsent(port)) {
			throw new InvalidTargetUrlException(Reason.INVALID_PORT, portSeparator + 1);
		}
		validateHost(host, hostStart);
	}

	// Classify the failing component without using the parser's message or echoing user input.
	private static InvalidTargetUrlException syntaxError(String value, int errorIndex) {
		int authorityStart = value.indexOf(SCHEME_SEPARATOR) + SCHEME_SEPARATOR.length();
		int authorityEnd = endOfAuthority(value, authorityStart);
		int userInfoSeparator = value.indexOf('@', authorityStart, authorityEnd);
		if (userInfoSeparator >= 0) {
			return new InvalidTargetUrlException(Reason.INVALID_USER_INFO, userInfoSeparator);
		}
		if (errorIndex > authorityEnd) return new InvalidTargetUrlException(Reason.INVALID_URL, errorIndex);

		int portSeparator = findPortSeparator(value, authorityStart, authorityEnd);
		boolean invalidPort = portSeparator > authorityStart && errorIndex > portSeparator;
		Reason reason = invalidPort ? Reason.INVALID_PORT : Reason.INVALID_HOST;
		return new InvalidTargetUrlException(reason, errorIndex);
	}

	private static int endOfAuthority(String value, int start) {
		int end = start;
		while (end < value.length() && "/?#".indexOf(value.charAt(end)) < 0) end++;
		return end;
	}

	private static int findPortSeparator(String value, int start, int end) {
		// Colons inside a bracketed IPv6 address are part of the host.
		int closingBracket = value.lastIndexOf(']', end - 1);
		boolean unclosedIpv6 = start < end && value.charAt(start) == '[' && closingBracket < start;
		if (unclosedIpv6) return -1;
		int afterHostBrackets = Math.max(start, closingBracket + 1);
		return value.indexOf(':', afterHostBrackets, end);
	}

	private static void validateHost(String host, int hostStart) {
		if (host.startsWith("[")) {
			// URI accepts IPv6 zone identifiers. A browser cannot open a link scoped to an interface.
			int zone = host.indexOf('%');
			if (zone >= 0) throw new InvalidTargetUrlException(Reason.INVALID_HOST, hostStart + zone);
			return;
		}
		String name = host.endsWith(".") ? host.substring(0, host.length() - 1) : host;
		validateHostLength(name, hostStart);

		// Browsers interpret numeric hosts as IPv4, including single numbers and octal or hex forms.
		if (!NUMERIC_HOST.matcher(name).matches()) return;
		try {
			Inet4Address.ofPosixLiteral(name);
		} catch (IllegalArgumentException invalid) {
			throw new InvalidTargetUrlException(Reason.INVALID_HOST, hostStart);
		}
	}

	private static void validateHostLength(String host, int hostStart) {
		// URI.getHost() supplies ASCII names. DNS reserves one length byte per label and a root byte.
		int length = host.length();
		if (length > MAX_HOST_LENGTH) {
			throw new InvalidTargetUrlException(Reason.HOST_TOO_LONG, hostStart + MAX_HOST_LENGTH, length, MAX_HOST_LENGTH);
		}
		for (int start = 0; start < length; ) {
			int dot = host.indexOf('.', start);
			int end = dot < 0 ? length : dot;
			if (end - start > MAX_LABEL_LENGTH) {
				throw new InvalidTargetUrlException(Reason.DOMAIN_LABEL_TOO_LONG,
						hostStart + start + MAX_LABEL_LENGTH, end - start, MAX_LABEL_LENGTH);
			}
			start = end + 1;
		}
	}

	enum Reason {
		INVALID_CONTENT, INVALID_URL, TOO_LONG, ENCODED_TOO_LONG,
		INVALID_HOST, HOST_TOO_LONG, DOMAIN_LABEL_TOO_LONG, INVALID_PORT, INVALID_SCHEME, INVALID_USER_INFO
	}

	static final class InvalidTargetUrlException extends RuntimeException {
		final Reason reason;
		final int index;
		final int actualLength;
		final int maxLength;

		private InvalidTargetUrlException(Reason reason, int index) {
			this(reason, index, 0, 0);
		}

		private InvalidTargetUrlException(Reason reason, int index, int actualLength, int maxLength) {
			this.reason = reason;
			this.index = index;
			this.actualLength = actualLength;
			this.maxLength = maxLength;
		}
	}
}
