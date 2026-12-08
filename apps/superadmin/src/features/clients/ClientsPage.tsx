// The «Клієнти» section (СА-2). Its addresses: #/clients[?filters], #/clients/new,
// #/clients/<id>, #/clients/<id>/grant.
import { useRef } from 'react';
import { useHash } from '../../app/router.js';
import { ClientCardPage } from './ClientCardPage.js';
import { ClientListPage } from './ClientListPage.js';
import { GrantPage } from './GrantPage.js';
import { NewClientPage } from './NewClientPage.js';

const PREFIX = '#/clients';

/** The segments of the address; a malformed one (`%`) is the list, not a crash. */
function segments(path: string): string[] {
  try {
    return path.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return [];
  }
}

export function ClientsPage() {
  const hash = useHash();
  const rest = hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : '';
  const [path = '', query = ''] = rest.split('?');
  const [id, sub] = segments(path);

  // True once the operator has moved inside the section.
  const first = useRef(path);
  const moved = useRef(false);
  if (path !== first.current) moved.current = true;
  const focus = moved.current;

  if (!id) return <ClientListPage key="list" query={query} focus={focus} />;
  if (id === 'new') return <NewClientPage key="new" focus={focus} />;
  if (sub === 'grant') return <GrantPage key={`${id}/grant`} id={id} focus={focus} />;
  return <ClientCardPage key={id} id={id} focus={focus} />;
}
