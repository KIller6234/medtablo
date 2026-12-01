import { formatMinutes } from '@medtablo/shared';

export function hello(): string {
  return `medtablo server (${formatMinutes(0)})`;
}
