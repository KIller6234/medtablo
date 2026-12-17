// Step-up (ADR 0038): a sensitive action answers 403 `step_up_required` until the session has
// a fresh authenticator code. The request layer then asks the screen for the code (ONE shared
// dialog, see features/stepup) and sends the same request again, so nothing typed is lost.
import { z } from 'zod';
import { t } from '../i18n/uk.js';
import { request } from './client.js';
import { ApiError } from './errors.js';

export const STEP_UP_REQUIRED = 'step_up_required';

/** Resolves when the code was accepted, rejects when the person gave up. */
export type StepUpPrompter = () => Promise<void>;

let prompter: StepUpPrompter | null = null;
let pending: Promise<void> | null = null;
/** When the server's mark ends (ms), as far as this tab knows; only a hint for the screens. */
let freshUntil = 0;

export function setStepUpPrompter(next: StepUpPrompter | null): () => void {
  prompter = next;
  return () => {
    if (prompter !== next) return;
    prompter = null;
    pending = null;
  };
}

/** True while this tab has seen a successful step-up that has not ended yet (a hint, not a check). */
export const isStepUpFresh = (now = Date.now()): boolean => freshUntil - 5_000 > now;

export function noteStepUp(until: string | null): void {
  freshUntil = until ? Date.parse(until) : 0;
}

const answer = z.object({ until: z.string() });

/** The call of the dialog; it never asks for a step-up itself. */
export async function submitStepUp(code: string): Promise<void> {
  const { until } = await request('POST', '/api/platform/auth/step-up', {
    body: { code },
    schema: answer,
    noStepUp: true,
  });
  noteStepUp(until);
}

/** Asks for the code; one dialog serves every request that waits for it. */
export function requestStepUp(): Promise<void> {
  if (!prompter) {
    return Promise.reject(new ApiError(403, STEP_UP_REQUIRED, t('stepUp.required')));
  }
  pending ??= prompter().finally(() => {
    pending = null;
  });
  return pending;
}

export const isStepUpError = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 403 && e.code === STEP_UP_REQUIRED;

/** Runs `send`; on `step_up_required` asks for the code and runs it once more. */
export async function withStepUp<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (e) {
    if (!isStepUpError(e)) throw e;
    freshUntil = 0;
    await requestStepUp();
    return send();
  }
}
