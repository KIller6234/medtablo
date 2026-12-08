import argon2 from 'argon2';

const MIN_ADMIN_PASSWORD_LENGTH = 10;
/** Explicit argon2id parameters (OWASP minimum: m >= 19 MiB, t >= 2, p = 1). */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;
import type { PrismaClient } from './generated/prisma/client.js';
import { seedPlatform } from './platform/seed.js';

// Demo data from reference/prototype/server.js -> seed(). Idempotent: safe to run repeatedly.
export const DEMO_ORG_ID = 'org_demo';

const A = '08:00–14:00';
const B = '14:00–18:00';
const C = '09:00–13:00';

// [spec uk, spec en, name uk, name en (CMU No. 55 transliteration), cabinet, floor, Mon-Fri]
type Row = [string, string, string, string, string, number, string[]];
export const DEMO_DOCTORS: Row[] = [
  [
    'Зав. відділенням',
    'Head of Department',
    'Уварова Оксана Олексіївна',
    'Uvarova Oksana Oleksiivna',
    '28',
    1,
    [A, A, A, A, A],
  ],
  [
    'Хірург-ортопед',
    'Orthopedic Surgeon',
    'Калинічев Станіслав Євгенович',
    'Kalynichev Stanislav Yevhenovych',
    '4',
    1,
    [A, B, A, B, A],
  ],
  [
    'Дитячий кардіолог',
    'Pediatric Cardiologist',
    'Алабужева Ірина Анатоліївна',
    'Alabuzheva Iryna Anatoliivna',
    '31',
    3,
    [B, A, B, A, B],
  ],
  [
    'ЕКГ',
    'ECG',
    'Волкова Тетяна Олександрівна',
    'Volkova Tetiana Oleksandrivna',
    '31',
    3,
    [A, A, A, A, A],
  ],
  [
    'Отоларинголог',
    'ENT Specialist',
    'Нарочна Світлана Анатоліївна',
    'Narochna Svitlana Anatoliivna',
    '12',
    1,
    [B, A, B, A, B],
  ],
  [
    'Офтальмолог',
    'Ophthalmologist',
    'Білоусова Ніно Ушангівна',
    'Bilousova Nino Ushanhivna',
    '9',
    1,
    [A, B, A, B, A],
  ],
  [
    'Невролог',
    'Neurologist',
    'Березовська Ольга Володимирівна',
    'Berezovska Olha Volodymyrivna',
    '8',
    1,
    [B, A, B, A, B],
  ],
  [
    'Гастроентеролог',
    'Gastroenterologist',
    'Варданян Валентина Михайлівна',
    'Vardanian Valentyna Mykhailivna',
    '26',
    2,
    [A, B, A, B, A],
  ],
  [
    'Дерматолог',
    'Dermatologist',
    'Шехватова Наталія Юріївна',
    'Shekhvatova Nataliia Yuriivna',
    '26',
    2,
    [B, A, B, A, B],
  ],
  [
    'Логопед',
    'Speech Therapist',
    'Домбровська Ірина Юріївна',
    'Dombrovska Iryna Yuriivna',
    '28а',
    2,
    [C, C, C, C, C],
  ],
  [
    'УЗД',
    'Ultrasound',
    'Горєлова Марія Олександрівна',
    'Horielova Mariia Oleksandrivna',
    '14',
    2,
    [A, A, A, A, A],
  ],
  [
    'Психолог',
    'Psychologist',
    'Власенко Людмила Євгенівна',
    'Vlasenko Liudmyla Yevhenivna',
    '27',
    2,
    [B, A, B, A, B],
  ],
  [
    'Фізіотерапевт',
    'Physiotherapist',
    'Романова Людмила Петрівна',
    'Romanova Liudmyla Petrivna',
    '21',
    3,
    [A, A, A, A, A],
  ],
];

const SHELTER_1 = [
  'Підвал головного корпусу, вхід з подвір’я (демо)',
  'Main building basement, entrance from the courtyard (demo)',
];
const SHELTER_23 = [
  'Підвал головного корпусу, сходи біля ліфта (демо)',
  'Main building basement, stairs next to the lift (demo)',
];

export interface SeedOptions {
  /** Plain admin password; required only when the admin user does not exist yet. */
  adminPassword?: string | undefined;
}

export async function seedDatabase(db: PrismaClient, opts: SeedOptions = {}): Promise<void> {
  const organizationId = DEMO_ORG_ID;

  await db.organization.upsert({
    where: { id: organizationId },
    update: {},
    create: {
      id: organizationId,
      name: 'Дитяча поліклініка',
      subtitle: 'Розклад прийому лікарів',
      theme: 'blue',
      region: 10,
      translations: { en: { name: "Children's Polyclinic", subtitle: 'Doctors’ schedule' } },
    },
  });

  const floorIds = new Map<number, string>();
  for (const [number, [uk, en]] of [
    [1, SHELTER_1],
    [2, SHELTER_23],
    [3, SHELTER_23],
  ] as const) {
    const floor = await db.floor.upsert({
      where: { organizationId_number: { organizationId, number } },
      update: {},
      create: {
        organizationId,
        number,
        name: `${number}`,
        shelter: uk,
        translations: { en: { shelter: en } },
      },
    });
    floorIds.set(number, floor.id);
  }

  for (const [code, name] of [
    ['uk', 'Українська'],
    ['en', 'English'],
  ] as const) {
    await db.language.upsert({
      where: { organizationId_code: { organizationId, code } },
      update: {},
      create: {
        organizationId,
        code,
        name,
        builtin: true,
        enabled: true,
        // A built-in row only holds overrides; the catalogue in packages/shared/locales covers the rest,
        // so a later edit of locales/*.json reaches already seeded databases.
        strings: {},
      },
    });
  }

  await db.settings.upsert({
    where: { organizationId },
    update: {},
    create: {
      organizationId,
      langRotation: { langs: ['uk', 'en'], seconds: 15 },
      alerts: { oblast: 10, regionId: null, partialAsYellow: true, siren: true },
      queue: {
        enabled: false,
        url: '',
        intervalSec: 10,
        listField: '',
        ticketField: 'ticket',
        cabinetField: 'cabinet',
      },
    },
  });

  // The schedule is only seeded into an empty organization, so edits made in the admin survive re-seeding.
  if ((await db.doctor.count({ where: { organizationId } })) === 0) {
    await db.doctor.createMany({
      data: DEMO_DOCTORS.map(([specUk, specEn, nameUk, nameEn, cabinet, floor, hours], i) => ({
        organizationId,
        floorId: floorIds.get(floor) ?? null,
        spec: specUk,
        name: nameUk,
        cabinet,
        hours,
        sortOrder: i,
        translations: { en: { spec: specEn, name: nameEn, note: '' } },
      })),
    });
  }

  // Before the admin user: tariffs and the pilot's access need no secret.
  await seedPlatform(db, organizationId);

  // `login` is globally unique: an `admin` that belongs to another organization blocks creation.
  const existing = await db.user.findUnique({ where: { login: 'admin' } });
  if (existing && existing.organizationId !== organizationId)
    throw new Error("Login 'admin' is already used by another organization");
  if (!existing) {
    if (!opts.adminPassword)
      throw new Error('SEED_ADMIN_PASSWORD is required to create the admin user');
    if (opts.adminPassword.length < MIN_ADMIN_PASSWORD_LENGTH)
      throw new Error(
        `SEED_ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`,
      );
    await db.user.create({
      data: {
        organizationId,
        login: 'admin',
        name: 'Адміністратор закладу',
        role: 'admin',
        passwordHash: await argon2.hash(opts.adminPassword, ARGON2_OPTIONS),
      },
    });
  }
}
