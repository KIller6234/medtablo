// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { UsersPanel } from './UsersPanel.js';

interface Call {
  key: string;
  body: unknown;
}
let calls: Call[];
let fail: Record<string, () => Response>;
/** Role of u1, the signed-in account of these tests. */
let ownRole: string;
let unconfirmed = false;
let branches: { id: string; name: string }[];
let staleIds: string[] | undefined;

const user = (id: string, login: string, role: string, over = {}) => ({
  id,
  login,
  name: '',
  role,
  createdAt: '2026-12-07T10:00:00.000Z',
  locked: false,
  ...over,
});

beforeEach(() => {
  calls = [];
  fail = {};
  ownRole = 'admin';
  unconfirmed = false;
  branches = [];
  staleIds = undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const key = `${method} ${url}`;
      if (key === 'GET /api/branches') return fail[key]?.() ?? json(200, { items: branches });
      if (key === 'GET /api/users') {
        return json(200, {
          items: [
            user('u1', 'admin', ownRole),
            user('u2', 'olena', 'editor', {
              name: 'Олена',
              ...(staleIds ? { branchIds: staleIds } : {}),
              ...(unconfirmed ? { email: 'olena@example.org', emailVerified: false } : {}),
            }),
            ...(ownRole === 'owner' ? [user('u4', 'ivan', 'admin')] : []),
            ...(ownRole === 'viewer' ? [user('u5', 'halyna', 'owner')] : []),
          ],
        });
      }
      const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined;
      calls.push({ key, body });
      if (fail[key]) return fail[key]();
      if (url.endsWith('/branches'))
        return json(200, user('u2', 'olena', 'editor', body as object));
      if (url.endsWith('/transfer-ownership')) return json(200, user('u4', 'ivan', 'owner'));
      if (method === 'POST') return json(201, user('u3', 'petro', 'viewer'));
      if (method === 'PATCH') return json(200, user('u2', 'olena', 'viewer'));
      return new Response(null, { status: 204 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const row = async (login: string) =>
  (await screen.findByRole('rowheader', { name: new RegExp(login) })).closest('tr')!;

describe('UsersPanel', () => {
  const two = [
    { id: 'b1', name: 'Головна' },
    { id: 'b2', name: 'Друга' },
  ];

  it('limits an editor to the chosen branches (КК-6), by keyboard', async () => {
    branches = two;
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    const olena = await row('olena');
    expect(await within(olena).findByText('Доступ до філій: усі філії')).toBeTruthy();
    expect(within(await row('admin')).queryByRole('button', { name: /^Філії/ })).toBeNull();
    await ue.click(within(olena).getByRole('button', { name: 'Філії: olena' }));
    const dialog = screen.getByRole('dialog', { name: 'Філії користувача olena' });
    const second = within(dialog).getByRole('checkbox', { name: 'Друга' });
    second.focus();
    await ue.keyboard(' ');
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти філії' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual([{ key: 'PUT /api/users/u2/branches', body: { branchIds: ['b2'] } }]);
    expect(within(await row('olena')).getByText('Доступ до філій: Друга')).toBeTruthy();
  });

  it('shows nothing about branches until the list is loaded, then retries a failure', async () => {
    branches = two;
    fail['GET /api/branches'] = () => json(500, errBody('internal_error', 'Збій списку'));
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    const olena = await row('olena');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Збій списку');
    expect(within(olena).queryByRole('button', { name: 'Філії: olena' })).toBeNull();
    expect(olena.textContent).not.toContain('Доступ до філій');
    await ue.click(screen.getByRole('button', { name: 'Додати користувача' }));
    let dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Збій списку/)).toBeTruthy();
    delete fail['GET /api/branches'];
    await ue.click(within(dialog).getByRole('button', { name: /^Спробувати ще/ }));
    expect(await within(dialog).findByRole('checkbox', { name: 'Друга' })).toBeTruthy();
    await ue.click(within(dialog).getByRole('button', { name: 'Скасувати' }));
    dialog = olena;
    expect(within(dialog).getByRole('button', { name: 'Філії: olena' })).toBeTruthy();
  });

  it('does not turn a list of vanished branches into "all" without a confirmation', async () => {
    branches = two;
    staleIds = ['gone'];
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(await screen.findByRole('button', { name: 'Філії: olena' }));
    const dialog = screen.getByRole('dialog');
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти філії' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Позначте філії');
    expect(calls).toEqual([]);
    await ue.click(within(dialog).getByRole('checkbox', { name: 'Дати доступ до всіх філій' }));
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти філії' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual([{ key: 'PUT /api/users/u2/branches', body: { branchIds: [] } }]);
  });

  it('offers branches to a new viewer, not to an administrator', async () => {
    branches = two;
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await row('olena');
    await ue.click(screen.getByRole('button', { name: 'Додати користувача' }));
    const dialog = screen.getByRole('dialog');
    await ue.click(await within(dialog).findByRole('checkbox', { name: 'Головна' }));
    await ue.selectOptions(within(dialog).getByLabelText('Роль'), 'admin');
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    await ue.selectOptions(within(dialog).getByLabelText('Роль'), 'viewer');
    await ue.type(within(dialog).getByLabelText('Логін'), 'petro');
    await ue.type(within(dialog).getByLabelText('Пароль'), 'Long-enough-pass1');
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'Long-enough-pass1');
    await ue.click(within(dialog).getByRole('button', { name: 'Додати' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls[0]!.body).toMatchObject({ role: 'viewer', branchIds: ['b1'] });
  });

  it('says in words that an address is not confirmed, and only for an address', async () => {
    unconfirmed = true;
    render(<UsersPanel selfId="u1" />);
    expect(within(await row('olena')).getByText('Пошта не підтверджена')).toBeTruthy();
    expect(within(await row('admin')).queryByText('Пошта не підтверджена')).toBeNull();
  });

  it('lists the users; the own account has no role change, reset or delete', async () => {
    render(<UsersPanel selfId="u1" />);
    const own = await row('admin');
    // The only button on the own row is the own e-mail (it asks for the password).
    expect(
      within(own)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Пошта: admin']);
    expect(within(own).queryByRole('combobox')).toBeNull();
    expect(own.textContent).toMatch(/це ви/);
    const other = await row('olena');
    expect(within(other).getByRole('combobox', { name: 'Роль: olena' })).toBeTruthy();
    expect(within(other).getByRole('button', { name: 'Задати пароль: olena' })).toBeTruthy();
    expect(within(other).getByRole('button', { name: 'Видалити: olena' })).toBeTruthy();
    // An administrator cannot change a colleague's address; only the owner can.
    expect(within(other).queryByRole('button', { name: 'Пошта: olena' })).toBeNull();
  });

  it('creates a user after checking the fields', async () => {
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(await screen.findByRole('button', { name: 'Додати користувача' }));
    const dialog = screen.getByRole('dialog', { name: 'Новий користувач' });
    await ue.type(within(dialog).getByLabelText('Логін'), 'petro');
    await ue.type(within(dialog).getByLabelText('Пароль'), 'short');
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'short');
    await ue.click(within(dialog).getByRole('button', { name: 'Додати' }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/10/);
    expect(calls).toEqual([]);
    await ue.clear(within(dialog).getByLabelText('Пароль'));
    await ue.type(within(dialog).getByLabelText('Пароль'), 'Long-enough-pass1');
    await ue.clear(within(dialog).getByLabelText('Пароль ще раз'));
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'Long-enough-pass1');
    await ue.click(within(dialog).getByRole('button', { name: 'Додати' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual([
      {
        key: 'POST /api/users',
        body: { login: 'petro', name: '', role: 'viewer', password: 'Long-enough-pass1' },
      },
    ]);
    expect(await row('petro')).toBeTruthy();
    expect(await screen.findByText('Користувача petro додано.')).toBeTruthy();
  });

  it('shows the server message (taken login) inside the dialog', async () => {
    fail['POST /api/users'] = () => json(409, errBody('login_taken', 'Такий логін уже зайнятий'));
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(await screen.findByRole('button', { name: 'Додати користувача' }));
    const dialog = screen.getByRole('dialog');
    await ue.type(within(dialog).getByLabelText('Логін'), 'olena');
    await ue.type(within(dialog).getByLabelText('Пароль'), 'Long-enough-pass1');
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'Long-enough-pass1');
    await ue.click(within(dialog).getByRole('button', { name: 'Додати' }));
    expect(await within(dialog).findByText('Такий логін уже зайнятий')).toBeTruthy();
  });

  it('changes a role only after a confirmation', async () => {
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    const select = within(await row('olena')).getByRole('combobox') as HTMLSelectElement;
    await ue.selectOptions(select, 'viewer');
    const dialog = screen.getByRole('alertdialog');
    expect(calls).toEqual([]);
    await ue.click(within(dialog).getByRole('button', { name: 'Змінити роль' }));
    await waitFor(() =>
      expect(calls).toEqual([{ key: 'PATCH /api/users/u2', body: { role: 'viewer' } }]),
    );
    await waitFor(() => expect(select.value).toBe('viewer'));
  });

  it('sets a new password', async () => {
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(await screen.findByRole('button', { name: 'Задати пароль: olena' }));
    const dialog = screen.getByRole('dialog');
    await ue.type(within(dialog).getByLabelText('Пароль'), 'Long-enough-pass1');
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'Long-enough-pass2');
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти пароль' }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/не збігаються/);
    await ue.clear(within(dialog).getByLabelText('Пароль ще раз'));
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'Long-enough-pass1');
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти пароль' }));
    await waitFor(() =>
      expect(calls).toEqual([
        { key: 'PUT /api/users/u2/password', body: { password: 'Long-enough-pass1' } },
      ]),
    );
  });

  it('deletes after a confirmation and keeps the focus on the page', async () => {
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(await screen.findByRole('button', { name: 'Видалити: olena' }));
    await ue.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    await waitFor(() => expect(screen.queryByRole('rowheader', { name: /olena/ })).toBeNull());
    expect(calls).toEqual([{ key: 'DELETE /api/users/u2', body: undefined }]);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Додати користувача' }));
  });

  it('labels the owner «Власник» and offers nothing that would change the account', async () => {
    ownRole = 'viewer'; // any signed-in account other than the owner
    render(<UsersPanel selfId="u1" />);
    const owner = await row('halyna');
    expect(owner.textContent).toMatch(/Власник/);
    expect(within(owner).queryByRole('combobox')).toBeNull();
    expect(within(owner).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /Передати власність/ })).toBeNull();
    const select = within(await row('olena')).getByRole('combobox') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['admin', 'editor', 'viewer']);
  });

  it('lets the owner hand the clinic to an administrator after a confirmation', async () => {
    ownRole = 'owner';
    const onTransferred = vi.fn();
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" onTransferred={onTransferred} />);
    expect(
      within(await row('olena')).queryByRole('button', { name: /Передати власність/ }),
    ).toBeNull();
    await ue.click(screen.getByRole('button', { name: 'Передати власність: ivan' }));
    const dialog = screen.getByRole('alertdialog');
    expect(calls).toEqual([]);
    await ue.click(within(dialog).getByRole('button', { name: 'Передати власність' }));
    await waitFor(() => expect(onTransferred).toHaveBeenCalled());
    expect(calls).toEqual([{ key: 'POST /api/users/u4/transfer-ownership', body: undefined }]);
  });
});

describe('UsersPanel: the plan limit', () => {
  it('shows the server message and keeps the form', async () => {
    const message = 'Ваш тариф дозволяє 5 користувачів, зверніться до адміністратора платформи';
    fail['POST /api/users'] = () => json(409, errBody('limit_reached', message));
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(await screen.findByRole('button', { name: 'Додати користувача' }));
    const dialog = screen.getByRole('dialog', { name: 'Новий користувач' });
    await ue.type(within(dialog).getByLabelText('Логін'), 'petro');
    await ue.type(within(dialog).getByLabelText('Пароль'), 'Another-Long-Passw0rd');
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'Another-Long-Passw0rd');
    await ue.click(within(dialog).getByRole('button', { name: 'Додати' }));
    expect(await within(dialog).findByText(message)).toBeTruthy();
  });
});

describe('e-mail of an account', () => {
  it('is entered when an account is created and checked first', async () => {
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(await screen.findByRole('button', { name: 'Додати користувача' }));
    const dialog = screen.getByRole('dialog', { name: 'Новий користувач' });
    await ue.type(within(dialog).getByLabelText('Логін'), 'petro');
    await ue.type(within(dialog).getByLabelText('Пошта (необов’язково)'), 'not-an-address');
    await ue.type(within(dialog).getByLabelText('Пароль'), 'Long-enough-pass1');
    await ue.type(within(dialog).getByLabelText('Пароль ще раз'), 'Long-enough-pass1');
    await ue.click(within(dialog).getByRole('button', { name: 'Додати' }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/name@example\.org/);
    expect(calls).toEqual([]);
    await ue.clear(within(dialog).getByLabelText('Пошта (необов’язково)'));
    await ue.type(within(dialog).getByLabelText('Пошта (необов’язково)'), 'petro@example.org');
    await ue.click(within(dialog).getByRole('button', { name: 'Додати' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toMatchObject({ login: 'petro', email: 'petro@example.org' });
  });

  it("the owner changes a colleague's address from the row", async () => {
    ownRole = 'owner';
    fail['PUT /api/users/u2/email'] = () =>
      json(200, user('u2', 'olena', 'editor', { name: 'Олена', email: 'new@example.org' }));
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(within(await row('olena')).getByRole('button', { name: 'Пошта: olena' }));
    const dialog = screen.getByRole('dialog', { name: 'Пошта користувача olena' });
    expect(within(dialog).queryByLabelText('Ваш поточний пароль')).toBeNull();
    await ue.type(within(dialog).getByLabelText('Пошта'), 'new@example.org');
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(calls).toEqual([
        { key: 'PUT /api/users/u2/email', body: { email: 'new@example.org' } },
      ]),
    );
    expect((await row('olena')).textContent).toContain('new@example.org');
  });

  it('the own address asks for the current password first', async () => {
    fail['PUT /api/users/u1/email'] = () =>
      json(200, user('u1', 'admin', 'admin', { email: 'me@example.org' }));
    const ue = userEvent.setup();
    render(<UsersPanel selfId="u1" />);
    await ue.click(within(await row('admin')).getByRole('button', { name: 'Пошта: admin' }));
    const dialog = screen.getByRole('dialog', { name: 'Пошта користувача admin' });
    await ue.type(within(dialog).getByLabelText('Пошта'), 'me@example.org');
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/поточний пароль/);
    expect(calls).toEqual([]);
    await ue.type(within(dialog).getByLabelText('Ваш поточний пароль'), 'my-current-pass');
    await ue.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(calls).toEqual([
        {
          key: 'PUT /api/users/u1/email',
          body: { email: 'me@example.org', currentPassword: 'my-current-pass' },
        },
      ]),
    );
  });
});
