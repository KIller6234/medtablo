// Step-up TOTP in the e2e specs (R1.4d, ADR 0038). The sign-in spent the code of the current time
// step; the code of the NEXT step is accepted at once (the server takes the window +-1) and is newer.
// One step-up per user and run: a second one would need yet another step.
import { expect, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../../apps/server/src/platform/totp.js';

export const STEP_UP_TITLE = 'Підтвердіть кодом із застосунку';

export const nextCode = (secret: string, ahead = 1): string =>
  totpCode(base32Decode(secret), totpStep(Date.now()) + ahead);

/** Does the step-up through the API from the signed-in page (the 5 minute mark is then on the session). */
export async function stepUpViaApi(page: Page, secret: string): Promise<void> {
  const status = await page.evaluate(async (code) => {
    const res = await fetch('/api/platform/auth/step-up', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    return res.status;
  }, nextCode(secret));
  expect(status).toBe(200);
}
