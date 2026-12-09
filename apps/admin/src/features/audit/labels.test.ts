import { describe, expect, it } from 'vitest';
import { actionLabel, actorLabel } from './labels.js';

const row = (action: string) =>
  ({
    id: 'x',
    createdAt: '2026-12-07T10:05:09.000Z',
    actor: 'Підтримка платформи',
    action,
  }) as never;

describe('support session rows', () => {
  it('reads as a visit of the platform support', () => {
    expect(actionLabel(row('support.session_start'))).toBe('Підтримка платформи увійшла в кабінет');
    expect(actionLabel(row('support.session_end'))).toBe('Підтримка платформи завершила сеанс');
    expect(actorLabel('Підтримка платформи')).toBe('Підтримка платформи');
  });
});
