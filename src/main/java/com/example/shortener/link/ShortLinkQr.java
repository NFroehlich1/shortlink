package com.example.shortener.link;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.util.Map;

import javax.imageio.ImageIO;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.WriterException;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

final class ShortLinkQr {
	private static final int SIZE_PIXELS = 512;
	private static final int MARGIN_MODULES = 4;

	private ShortLinkQr() {}

	static byte[] png(URI shortUrl) {
		try {
			var hints = Map.of(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M, EncodeHintType.MARGIN, MARGIN_MODULES);
			var matrix = new QRCodeWriter().encode(shortUrl.toASCIIString(), BarcodeFormat.QR_CODE, SIZE_PIXELS, SIZE_PIXELS, hints);
			var image = new BufferedImage(matrix.getWidth(), matrix.getHeight(), BufferedImage.TYPE_BYTE_BINARY);
			var pixels = image.getRaster();
			for (int y = 0; y < matrix.getHeight(); y++) {
				for (int x = 0; x < matrix.getWidth(); x++) pixels.setSample(x, y, 0, matrix.get(x, y) ? 0 : 1);
			}
			var bytes = new ByteArrayOutputStream();
			ImageIO.write(image, "png", bytes);
			return bytes.toByteArray();
		} catch (WriterException | IOException error) {
			throw new IllegalStateException("Could not generate QR code", error);
		}
	}
}
