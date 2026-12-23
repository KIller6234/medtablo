// The «Партнери» section (СА-10, ADR 0050). Addresses: #/partners[?filters], #/partners/report,
// #/partners/<id>. The platform owner and the manager; the server decides every call again.
import { useRef } from 'react';
import { useHash } from '../../app/router.js';
import { PartnerCardPage } from './PartnerCardPage.js';
import { PartnerList } from './PartnerList.js';
import { ReportPage } from './ReportPage.js';

const PREFIX = '#/partners';

/** The first segment of the address; a malformed one (`%`) counts as none, not a crash. */
function firstSegment(path: string): string {
  try {
    return decodeURIComponent(path.split('/').filter(Boolean)[0] ?? '');
  } catch {
    return '';
  }
}

export function PartnersPage() {
  const hash = useHash();
  const rest = hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : '';
  const [path = '', query = ''] = rest.split('?');
  const id = firstSegment(path);
  const first = useRef(path);
  const moved = useRef(false);
  if (path !== first.current) moved.current = true;
  if (!id) return <PartnerList key="list" query={query} focus={moved.current} />;
  if (id === 'report') return <ReportPage key="report" query={query} focus={moved.current} />;
  return <PartnerCardPage key={id} id={id} focus={moved.current} />;
}
