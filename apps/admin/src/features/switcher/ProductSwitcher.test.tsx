// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.js';
import { json, makeUser, mockApi } from '../../test/helpers.js';

const cabinets = vi.hoisted(() => ({ list: ['medical'] as string[] }));
vi.mock('./flag.js', async (orig) => {
  const real = await orig<typeof import('./flag.js')>();
  return {
    ...real,
    get CABINET_PRODUCTS() {
      return cabinets.list;
    },
  };
});

const access = { status: 'active', endsAt: null, readOnly: false, suspendsAt: null, options: [] };
const branches = [
  { id: 'b1', name: 'Центральна лікарня імені видатного українського лікаря', address: '' },
  { id: 'b2', name: 'Філія № 2', address: '' },
];
const products = [
  { code: 'medical', name: 'МедТабло' },
  { code: 'education', name: 'Освіта' },
];

function open(over: { products?: typeof products; branches?: typeof branches; fail?: boolean }) {
  const ps = over.products ?? products;
  const bs = over.branches ?? branches;
  const calls: string[] = [];
  mockApi({
    'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
    'GET /api/access': () => json(200, access),
    'GET /api/floors': () => json(200, { items: [] }),
    'GET /api/doctors': () => json(200, { items: [] }),
    ...Object.fromEntries(
      [
        '/api/switcher',
        '/api/switcher?product=education',
        '/api/switcher?product=medical&branch=b2',
      ].map((u) => [
        `GET ${u}`,
        () => {
          calls.push(u);
          if (over.fail) return json(500, {});
          const code = u.includes('education') ? 'education' : 'medical';
          return json(200, {
            products: ps,
            branches: bs,
            selected: { productCode: code, branchId: u.includes('b2') ? 'b2' : 'b1' },
            truncated: false,
          });
        },
      ]),
    ),
  });
  render(<App />);
  return calls;
}

beforeEach(() => {
  window.sessionStorage.clear();
  cabinets.list = ['medical'];
  window.history.replaceState(null, '', window.location.pathname);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the product and branch switcher', () => {
  it('shows labelled selects when there is a choice and remembers it', async () => {
    cabinets.list = ['medical', 'education'];
    open({});
    const group = await screen.findByRole('group', { name: 'Продукт і філія' });
    const product = within(group).getByLabelText('Продукт');
    expect(within(group).getByLabelText('Філія')).toHaveProperty('value', 'b1');
    await userEvent.selectOptions(product, 'education');
    await waitFor(() => expect(product).toHaveProperty('value', 'education'));
    const saved = JSON.parse(window.sessionStorage.getItem('medtablo.switcher.id-admin') ?? 'null');
    expect(saved.productCode).toBe('education');
  });

  it('announces a changed branch in a status region that exists before the change', async () => {
    open({});
    const group = await screen.findByRole('group', { name: 'Продукт і філія' });
    const status = within(group).getByRole('status');
    expect(status.textContent).toBe('');
    await userEvent.selectOptions(within(group).getByLabelText('Філія'), 'b2');
    await waitFor(() => expect(status.textContent).toBe('Філія: Філія № 2'));
    expect(within(group).getByRole('status')).toBe(status);
  });

  it('sends the saved choice as a hint and shows what the server accepted', async () => {
    window.sessionStorage.setItem(
      'medtablo.switcher.id-admin',
      JSON.stringify({ productCode: 'medical', branchId: 'b2' }),
    );
    const calls = open({});
    const group = await screen.findByRole('group', { name: 'Продукт і філія' });
    expect(calls).toContain('/api/switcher?product=medical&branch=b2');
    expect(within(group).getByLabelText('Філія')).toHaveProperty('value', 'b2');
  });

  it('has no "all branches" option: the data of the cabinet always belongs to one branch', async () => {
    open({});
    const group = await screen.findByRole('group', { name: 'Продукт і філія' });
    const options = within(within(group).getByLabelText('Філія')).getAllByRole('option');
    expect(options.map((o) => o.getAttribute('value'))).toEqual(['b1', 'b2']);
  });

  it('sends the selected branch with the floors and doctors calls', async () => {
    window.sessionStorage.setItem(
      'medtablo.switcher.id-admin',
      JSON.stringify({ productCode: 'medical', branchId: 'b2' }),
    );
    open({});
    await screen.findByRole('group', { name: 'Продукт і філія' });
    await waitFor(() => {
      const withBranch = vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, init]) =>
            String(url).startsWith('/api/doctors') &&
            new Headers(init?.headers).get('x-branch-id') === 'b2',
        );
      expect(withBranch.length).toBeGreaterThan(0);
    });
    // the switcher itself is not branch scoped
    const switcherCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).startsWith('/api/switcher'));
    for (const [, init] of switcherCalls) {
      expect(new Headers(init?.headers).get('x-branch-id')).toBeNull();
    }
  });

  it('ignores a broken saved value', async () => {
    window.sessionStorage.setItem('medtablo.switcher.id-admin', '{not json');
    open({});
    expect(await screen.findByRole('group', { name: 'Продукт і філія' })).toBeTruthy();
  });

  it('offers only products that have a cabinet', async () => {
    open({});
    const group = await screen.findByRole('group', { name: 'Продукт і філія' });
    expect(within(group).queryByLabelText('Продукт')).toBeNull();
  });

  it('is hidden in a production build (VITE_SWITCHER=false) and asks nothing', async () => {
    vi.stubEnv('VITE_SWITCHER', 'false');
    open({});
    await screen.findByRole('navigation', { name: 'Розділи' });
    expect(screen.queryByRole('group', { name: 'Продукт і філія' })).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/switcher'),
      expect.anything(),
    );
  });

  it('VITE_SWITCHER=true shows it', async () => {
    vi.stubEnv('VITE_SWITCHER', 'true');
    open({});
    expect(await screen.findByRole('group', { name: 'Продукт і філія' })).toBeTruthy();
  });

  it('does not hand the choice over to another user', async () => {
    window.sessionStorage.setItem(
      'medtablo.switcher.someone-else',
      JSON.stringify({ productCode: 'medical', branchId: 'b2' }),
    );
    const calls = open({});
    await screen.findByRole('group', { name: 'Продукт і філія' });
    expect(calls).toEqual(['/api/switcher']);
  });

  it('works when the storage throws', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    open({});
    expect(await screen.findByRole('group', { name: 'Продукт і філія' })).toBeTruthy();
  });

  it('is hidden when there is one product and one branch', async () => {
    open({ products: products.slice(0, 1), branches: branches.slice(0, 1) });
    await screen.findByRole('navigation', { name: 'Розділи' });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/switcher', expect.anything()));
    expect(screen.queryByRole('group', { name: 'Продукт і філія' })).toBeNull();
  });

  it('shows only the branch select when there is a single product', async () => {
    open({ products: products.slice(0, 1) });
    const group = await screen.findByRole('group', { name: 'Продукт і філія' });
    expect(within(group).queryByLabelText('Продукт')).toBeNull();
    expect(within(group).getByLabelText('Філія')).toBeTruthy();
  });

  it('a failed answer leaves the cabinet working without the switcher', async () => {
    open({ fail: true });
    await screen.findByRole('navigation', { name: 'Розділи' });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/switcher', expect.anything()));
    expect(screen.queryByRole('group', { name: 'Продукт і філія' })).toBeNull();
  });
});
