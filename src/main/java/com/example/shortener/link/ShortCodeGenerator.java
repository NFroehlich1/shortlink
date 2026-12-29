package com.example.shortener.link;

import java.security.SecureRandom;

import org.springframework.stereotype.Component;

@Component
public class ShortCodeGenerator {

	private static final String ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
	private static final int LENGTH = 8;

	private final SecureRandom random = new SecureRandom();

	public ShortCode generate() {
		StringBuilder code = new StringBuilder(LENGTH);
		for (int i = 0; i < LENGTH; i++) {
			int randomIndex = random.nextInt(ALPHABET.length());
			char randomCharacter = ALPHABET.charAt(randomIndex);
			code.append(randomCharacter);
		}
		return new ShortCode(code.toString());
	}
}
