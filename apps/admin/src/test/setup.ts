// Vitest setupFiles: unmount Testing Library trees after each test (jsdom files only).
import { afterEach } from 'vitest';

if (typeof document !== 'undefined') {
  const { cleanup } = await import('@testing-library/react');
  afterEach(() => cleanup());
}
