import { describe, expect, it } from 'vitest';
import { SUPPORT_LIMITS } from '@medtablo/shared';
import { AppError } from '../http-errors.js';
import {
  attachmentDisposition,
  cleanFileName,
  detectAttachmentType,
  prepareAttachments,
} from './attachments.js';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
const JPG = [0xff, 0xd8, 0xff, 0xe0, 0, 16];
const WEBP = [0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1];
const PDF = [...Buffer.from('%PDF-1.7\n')];
const b64 = (bytes: readonly number[] | Buffer) => Buffer.from(bytes).toString('base64');

describe('detectAttachmentType', () => {
  it('knows the four allowed types by their first bytes', () => {
    expect(detectAttachmentType(Uint8Array.from(PNG))).toBe('image/png');
    expect(detectAttachmentType(Uint8Array.from(JPG))).toBe('image/jpeg');
    expect(detectAttachmentType(Uint8Array.from(WEBP))).toBe('image/webp');
    expect(detectAttachmentType(Uint8Array.from(PDF))).toBe('application/pdf');
  });

  it('refuses everything else, however it is named', () => {
    const hostile = [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from('<html><script>alert(1)</script></html>'),
      Buffer.from('GIF89a......'),
      Buffer.from('MZ\x90\x00'),
      Buffer.from('PK\x03\x04'),
      Buffer.from('#!/bin/sh\n'),
      Buffer.from(' %PDF-1.4'), // a leading space: not a PDF
      Buffer.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]), // RIFF WAVE
      Buffer.from([0x89, 0x50, 0x4e, 0x47]), // a truncated PNG signature
      Buffer.alloc(0),
    ];
    for (const file of hostile) expect(detectAttachmentType(file)).toBeNull();
  });
});

describe('cleanFileName', () => {
  it('takes the extension of the detected type, not the one that was sent', () => {
    expect(cleanFileName('photo.png', 'pdf')).toBe('photo.pdf');
    expect(cleanFileName('report', 'pdf')).toBe('report.pdf');
    expect(cleanFileName('archive.tar.gz', 'png')).toBe('archive.tar.png');
  });

  it('drops the path, control and bidi characters, leading dots and forbidden characters', () => {
    expect(cleanFileName('../../etc/passwd', 'png')).toBe('passwd.png');
    expect(cleanFileName('C:\\Users\\a\\scan.JPG', 'jpg')).toBe('scan.jpg');
    expect(cleanFileName('a\u202Eb\u0000c.pdf', 'pdf')).toBe('abc.pdf');
    expect(cleanFileName('.htaccess', 'png')).toBe('htaccess.png');
    expect(cleanFileName('a<b>|c?.png', 'png')).toBe('a_b__c_.png');
    expect(cleanFileName('', 'png')).toBe('file.png');
    expect(cleanFileName('...', 'png')).toBe('file.png');
  });

  it('keeps Ukrainian names and cuts a long one to the column limit', () => {
    expect(cleanFileName('Знімок екрана.png', 'png')).toBe('Знімок екрана.png');
    const long = cleanFileName(`${'я'.repeat(300)}.png`, 'png');
    expect([...long].length).toBe(SUPPORT_LIMITS.attachment.nameMax);
    expect(long.endsWith('.png')).toBe(true);
  });
});

describe('prepareAttachments', () => {
  it('prepares a good file with its size, hash and a name that matches the type', () => {
    const [file] = prepareAttachments([{ name: 'a.exe', data: b64(PNG) }]);
    expect(file).toMatchObject({ name: 'a.png', mime: 'image/png', bytes: PNG.length });
    expect(file!.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  const refusal = (fn: () => unknown): AppError => {
    try {
      fn();
    } catch (e) {
      return e as AppError;
    }
    throw new Error('not refused');
  };

  it('refuses a file whose bytes are not an allowed type even with an image name and header', () => {
    const e = refusal(() =>
      prepareAttachments([{ name: 'pic.png', data: b64(Buffer.from('<svg onload=alert(1)>')) }]),
    );
    expect([e.statusCode, e.code]).toEqual([415, 'attachment_type']);
  });

  it('refuses an empty file and a file over 2 MiB, accepts exactly 2 MiB', () => {
    expect(refusal(() => prepareAttachments([{ name: 'a.png', data: '' }])).code).toBe(
      'attachment_empty',
    );
    const max = Buffer.alloc(SUPPORT_LIMITS.attachment.maxBytes, 0);
    Buffer.from(PNG).copy(max);
    expect(prepareAttachments([{ name: 'a.png', data: max.toString('base64') }])[0]!.bytes).toBe(
      SUPPORT_LIMITS.attachment.maxBytes,
    );
    const over = Buffer.alloc(SUPPORT_LIMITS.attachment.maxBytes + 1, 0);
    Buffer.from(PNG).copy(over);
    const e = refusal(() => prepareAttachments([{ name: 'a.png', data: over.toString('base64') }]));
    expect([e.statusCode, e.code]).toEqual([413, 'attachment_too_large']);
  });

  it('refuses a fourth file', () => {
    const file = { name: 'a.png', data: b64(PNG) };
    expect(prepareAttachments([file, file, file])).toHaveLength(3);
    expect(refusal(() => prepareAttachments([file, file, file, file])).code).toBe(
      'attachment_count',
    );
  });
});

describe('attachmentDisposition', () => {
  it('is always an attachment, with an ASCII fallback and the encoded real name', () => {
    expect(attachmentDisposition('Знімок (1).png')).toBe(
      `attachment; filename="______ (1).png"; filename*=UTF-8''%D0%97%D0%BD%D1%96%D0%BC%D0%BE%D0%BA%20%281%29.png`,
    );
  });
  it('cannot break out of the quoted name', () => {
    const header = attachmentDisposition('a";x=y\r\n.png');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.startsWith('attachment; filename="a__x=y__.png"')).toBe(true);
  });
});
