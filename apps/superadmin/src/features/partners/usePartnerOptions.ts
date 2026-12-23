import { useEffect, useState } from 'react';
import { partnerOptions } from '../../api/partners.js';

export interface PartnerChoice {
  id: string;
  name: string;
  status: 'active' | 'suspended';
}

/**
 * The partners for a filter or a select. An extra of the client screens: when the list cannot be
 * loaded the screen still works, only without the partner choices.
 */
export function usePartnerOptions(): PartnerChoice[] {
  const [items, setItems] = useState<PartnerChoice[]>([]);
  useEffect(() => {
    const ctrl = new AbortController();
    partnerOptions(ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) setItems(res.items);
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, []);
  return items;
}
