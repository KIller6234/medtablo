import { describe, expect, it } from 'vitest';
import {
  SUPPORT_LIMITS,
  supportMessageCreateSchema,
  supportTeamReplySchema,
  supportTicketCreateSchema,
} from './support.js';

const png = btoa(String.fromCharCode(0x89, 0x50));

describe('support schemas', () => {
  it('accepts a request and defaults the category and the attachments', () => {
    expect(supportTicketCreateSchema.parse({ subject: 'Екран не працює', body: 'Текст' })).toEqual({
      subject: 'Екран не працює',
      category: 'other',
      body: 'Текст',
      attachments: [],
    });
  });

  it('keeps line breaks of a text but refuses control and bidi characters', () => {
    expect(supportMessageCreateSchema.parse({ body: 'a\r\nb\tc' }).body).toBe('a\nb\tc');
    for (const body of ['a\u0000b', 'a\u202Eb', 'a\u200Bb', '   ', '']) {
      expect(supportMessageCreateSchema.safeParse({ body }).success, JSON.stringify(body)).toBe(
        false,
      );
    }
    expect(supportTicketCreateSchema.safeParse({ subject: 'a\nb', body: 'x' }).success).toBe(false);
  });

  it('cuts the lengths', () => {
    const long = (n: number) => 'я'.repeat(n);
    expect(supportTicketCreateSchema.safeParse({ subject: long(151), body: 'x' }).success).toBe(
      false,
    );
    expect(supportTicketCreateSchema.safeParse({ subject: 'ab', body: 'x' }).success).toBe(false);
    expect(
      supportMessageCreateSchema.safeParse({ body: long(SUPPORT_LIMITS.body.max) }).success,
    ).toBe(true);
    expect(
      supportMessageCreateSchema.safeParse({ body: long(SUPPORT_LIMITS.body.max + 1) }).success,
    ).toBe(false);
  });

  it('allows three attachments, not four, and only base64', () => {
    const file = { name: 'a.png', data: png };
    expect(
      supportMessageCreateSchema.safeParse({ body: 'x', attachments: [file, file, file] }).success,
    ).toBe(true);
    expect(
      supportMessageCreateSchema.safeParse({ body: 'x', attachments: [file, file, file, file] })
        .success,
    ).toBe(false);
    expect(
      supportMessageCreateSchema.safeParse({
        body: 'x',
        attachments: [{ name: 'a.png', data: 'not base64!!' }],
      }).success,
    ).toBe(false);
  });

  it('lets the team choose in_progress, waiting_client or resolved, never "new"', () => {
    expect(supportTeamReplySchema.parse({ body: 'x' }).status).toBe('waiting_client');
    expect(supportTeamReplySchema.safeParse({ body: 'x', status: 'new' }).success).toBe(false);
    expect(supportTeamReplySchema.safeParse({ body: 'x', status: 'resolved' }).success).toBe(true);
  });
});
