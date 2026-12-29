package com.example.shortener.security;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import static org.assertj.core.api.Assertions.assertThat;

class LoginFailureTest {
	@ParameterizedTest
	@CsvSource({
			"authorization_request_not_found, COOKIE_MISSING,  cookie_missing,  browser",
			"invalid_state_parameter,         COOKIE_MISMATCH, cookie_mismatch, browser",
			"authorization_request_not_found, EXPIRED,         expired,         expired",
			"invalid_state_parameter,         HANDSHAKE,       handshake,       failed"
	})
	void preservesTheLocalCauseWhenTheLoginRequestCannotBeMatched(
			String providerCode, LoginFailure cause, String logStage, String publicReason) {
		var failure = LoginFailure.fromProviderCode(providerCode, cause);

		assertThat(failure.logStage()).isEqualTo(logStage);
		assertThat(failure.publicReason()).isEqualTo(publicReason);
	}

	@ParameterizedTest
	@CsvSource({
			"access_denied,          cancelled, cancelled",
			"invalid_token_response, exchange,  failed",
			"invalid_grant,          exchange,  failed",
			"invalid_client,         exchange,  failed",
			"invalid_id_token,       identity,  failed",
			"invalid_nonce,          identity,  failed",
			"invalid_token,          identity,  failed",
			"unknown_provider_code,  provider,  failed"
	})
	void mapsProviderErrorsToKnownLogStagesAndBrowserMessages(
			String providerCode, String logStage, String publicReason) {
		var failure = LoginFailure.fromProviderCode(providerCode, LoginFailure.HANDSHAKE);

		assertThat(failure.logStage()).isEqualTo(logStage);
		assertThat(failure.publicReason()).isEqualTo(publicReason);
	}
}
