// Server answers for the component tests of this folder (not imported by the app).
import type { ClientCard, ClientList, FormOptions } from '../../api/clients.js';

export const options: FormOptions = {
  today: '2026-12-08',
  regions: Array.from({ length: 27 }, (_, i) => (i === 10 ? 'Київська' : `Область ${i}`)),
  products: [
    { code: 'medical', name: 'МедТабло', status: 'on_sale' },
    { code: 'sport', name: 'Спорт', status: 'draft' },
  ],
  plans: [
    {
      id: 'p1',
      name: 'Старт',
      productCodes: ['medical'],
      priceKind: 'per_org',
      period: 'month',
      priceKop: 49_000,
      limits: { screens: 2, branches: 1, users: 3 },
      defaultOptions: ['queue'],
    },
  ],
};

export const list: ClientList = {
  total: 1,
  page: 1,
  pageSize: 50,
  items: [
    {
      id: 'c1',
      name: 'Поліклініка № 1',
      edrpou: '12345678',
      region: 10,
      screens: 4,
      accesses: [
        { productCode: 'medical', status: 'active', kind: 'no_subscription', endsOn: null },
      ],
    },
  ],
};

const access = {
  productCode: 'medical',
  productName: 'МедТабло',
  planName: 'Старт',
  kind: 'subscription' as const,
  startsOn: '2026-01-01',
  limits: { screens: 2, branches: 1, users: 3 },
  options: ['queue' as const],
  branchIds: ['b1'],
  priceKop: 49_000,
  discountPct: 0,
  note: 'договір 1',
};

export const card: ClientCard = {
  client: {
    id: 'c1',
    name: 'Поліклініка № 1',
    edrpou: '12345678',
    region: 10,
    contacts: { person: 'Олена', phone: '+380', email: 'o@example.org' },
    createdAt: '2026-12-01T10:00:00.000Z',
    uuid: 'uuid-1',
    slug: null,
    maxBranches: null,
    maxScreens: 5,
    maxUsers: null,
  },
  addresses: { uuid: 'https://boards.example.org/organization/uuid-1', slug: null },
  accesses: [
    {
      ...access,
      id: 'e1',
      status: 'active',
      endsOn: '2027-01-31',
      endsAt: '2027-01-31T21:59:59.999Z',
    },
    {
      ...access,
      id: 'e0',
      status: 'closed',
      endsOn: '2026-06-30',
      endsAt: '2026-06-30T20:59:59.999Z',
    },
  ],
  branches: [{ id: 'b1', name: 'Корпус 2', address: 'вул. Лісова, 1' }],
  screens: [{ id: 's1', name: 'Хол', branchId: 'b1', floor: 1, paired: true, lastSeenAt: null }],
  users: [
    { id: 'u1', login: 'admin@c1', name: 'Адмін', role: 'admin' },
    { id: 'u2', login: 'editor@c1', name: 'Редактор', role: 'editor' },
  ],
};
