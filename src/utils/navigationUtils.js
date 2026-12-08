/**
 * Validates and sanitizes an internal portal returnTo path to prevent open-redirect issues.
 */
export function sanitizeInternalReturnTo(rawReturnTo, requiredPrefix, fallbackPath = null) {
  if (!rawReturnTo || typeof rawReturnTo !== 'string') {
    return fallbackPath;
  }

  const trimmed = rawReturnTo.trim();
  if (!trimmed || /[\r\n\0\\]/.test(trimmed)) {
    return fallbackPath;
  }

  if (!trimmed.startsWith(requiredPrefix) || trimmed.startsWith('//')) {
    return fallbackPath;
  }

  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (
      parsed.origin !== 'http://localhost' ||
      !parsed.pathname.startsWith(requiredPrefix) ||
      parsed.pathname.startsWith('//')
    ) {
      return fallbackPath;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallbackPath;
  }
}

export function sanitizeProReturnTo(rawReturnTo, fallbackPath = null) {
  return sanitizeInternalReturnTo(rawReturnTo, '/pro/', fallbackPath);
}

export function sanitizePharmacyReturnTo(rawReturnTo, fallbackPath = null) {
  return sanitizeInternalReturnTo(rawReturnTo, '/pharmacy/', fallbackPath);
}
