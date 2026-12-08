import crypto from 'crypto';

/**
 * Reviewer test login (Google Play review team).
 *
 * Enabled only when BOTH env vars are set:
 *   REVIEW_TEST_PHONE  one or more 10-digit Indian mobile numbers, comma-separated
 *   REVIEW_TEST_OTP    fixed 4–8 digit OTP for those numbers
 *
 * Only an exact listed number skips the SMS provider (Message Central) and is
 * accepted with exactly that OTP. Every other number keeps the normal SMS flow.
 * Unset either variable to turn the bypass off.
 */

export const REVIEW_TEST_VERIFICATION_ID = 'review-test-otp';

function last10(input: unknown): string {
  const digits = String(input ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function reviewPhones(): Set<string> {
  return new Set(
    String(process.env.REVIEW_TEST_PHONE || '')
      .split(',')
      .map((p) => last10(p))
      .filter((p) => /^[6-9]\d{9}$/.test(p))
  );
}

function reviewOtp(): string | null {
  const otp = String(process.env.REVIEW_TEST_OTP || '').trim();
  return /^\d{4,8}$/.test(otp) ? otp : null;
}

export function isReviewTestEnabled(): boolean {
  return reviewPhones().size > 0 && reviewOtp() !== null;
}

/** True only if the bypass is configured and `phone` is exactly a configured reviewer number. */
export function isReviewTestPhone(phone: unknown): boolean {
  if (!isReviewTestEnabled()) return false;
  const p = last10(phone);
  return p.length === 10 && reviewPhones().has(p);
}

/** Constant-time compare of the submitted OTP with the configured reviewer OTP. */
export function isReviewTestOtp(otp: unknown): boolean {
  const expected = reviewOtp();
  if (!expected) return false;
  const given = Buffer.from(String(otp ?? '').trim());
  const want = Buffer.from(expected);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}
