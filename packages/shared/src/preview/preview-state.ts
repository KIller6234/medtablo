// The state of a board for the template preview of the cabinet (ADR 0055): built here from demo data only, in the
// compact form of the server (`apps/server/src/*/state.ts`), so the player draws it with the very component of a
// real screen. Pure: the instant is an argument, nothing is read from a tenant, a clock or a network.
import { kyivMoment, WEEK_KINDS } from '../products/common/calendar.js';
import { cultureStatusCode, type PlayerCulture } from '../products/culture/player.js';
import {
  CULTURE_DEMO_EVENTS,
  CULTURE_DEMO_VENUES,
  cultureDemoShows,
} from '../products/culture/demo.js';
import { CULTURE_LIMITS } from '../products/culture/limits.js';
import { DEMO_BELLS, DEMO_GROUPS, demoLessons } from '../products/education/demo.js';
import type { PlayerEdu } from '../products/education/player.js';
import { DEMO_SECTIONS, DEMO_VENUES, demoSessions } from '../products/sport/demo.js';
import type { PlayerSport } from '../products/sport/player.js';
import {
  TRANSPORT_DEMO_ROUTES,
  TRANSPORT_DEMO_STOPS,
  transportDemoDepartures,
} from '../products/transport/demo.js';
import {
  transportKindCode,
  transportStatusCode,
  type PlayerTransport,
} from '../products/transport/player.js';
import { TRANSPORT_LIMITS } from '../products/transport/limits.js';
import { DEFAULT_LANG_ROTATION } from '../schemas/lang-rotation.js';
import type { PlayerState } from '../schemas/player-state.js';
import { PREVIEW_DOCTORS } from './medical-demo.js';
import type { PreviewTemplate } from './templates.js';

const nonEmpty = (k: string, v: string) => (v === '' ? {} : { [k]: v });
const indexOf = (names: readonly string[]) => new Map(names.map((n, i) => [n, i]));

/** Name and subtitle of the demo institution of every template (uk and en). */
const ORGANIZATIONS: Record<
  PreviewTemplate,
  { name: string; subtitle: string; en: { name: string; subtitle: string } }
> = {
  medical: {
    name: 'Дитяча поліклініка',
    subtitle: 'Розклад прийому лікарів',
    en: { name: "Children's Polyclinic", subtitle: 'Doctors’ schedule' },
  },
  education: {
    name: 'Загальноосвітня школа',
    subtitle: 'Розклад занять',
    en: { name: 'Secondary School', subtitle: 'Class timetable' },
  },
  sport: {
    name: 'Спортивний клуб',
    subtitle: 'Розклад тренувань',
    en: { name: 'Sports Club', subtitle: 'Training timetable' },
  },
  culture: {
    name: 'Міський театр',
    subtitle: 'Афіша',
    en: { name: 'City Theatre', subtitle: 'Events' },
  },
  transport: {
    name: 'Автовокзал',
    subtitle: 'Відправлення',
    en: { name: 'Bus Station', subtitle: 'Departures' },
  },
};

function educationBlock(): PlayerEdu {
  const groups = indexOf(DEMO_GROUPS);
  return {
    own: null,
    groups: DEMO_GROUPS.map((name) => ({ name })),
    bells: DEMO_BELLS.map((b) => ({ n: b.number, from: b.startTime, to: b.endTime })),
    lessons: demoLessons().map((l) => ({
      g: groups.get(l.group)!,
      d: l.weekday,
      n: l.lessonNumber,
      s: l.subject,
      ...nonEmpty('t', l.teacher),
      ...nonEmpty('r', l.room),
      ...(l.week === 'all' ? {} : { w: WEEK_KINDS.indexOf(l.week) }),
    })),
    subs: [],
    holidays: [],
  };
}

function sportBlock(): PlayerSport {
  const venues = indexOf(DEMO_VENUES.map((v) => v.name));
  const sections = indexOf(DEMO_SECTIONS.map((s) => s.name));
  return {
    own: null,
    venues: DEMO_VENUES.map((v) => ({
      name: v.name,
      ...(v.capacity !== null ? { cap: v.capacity } : {}),
    })),
    sections: DEMO_SECTIONS.map((s) => ({
      name: s.name,
      ...(s.ageMin !== null ? { a: s.ageMin } : {}),
      ...(s.ageMax !== null ? { b: s.ageMax } : {}),
      ...nonEmpty('l', s.level),
    })),
    sessions: demoSessions().map((s) => ({
      k: sections.get(s.section)!,
      v: venues.get(s.venue)!,
      d: s.weekday,
      f: s.startTime,
      e: s.endTime,
      ...nonEmpty('c', s.coach),
      ...nonEmpty('o', s.note),
    })),
    changes: [],
    holidays: [],
  };
}

function cultureBlock(today: string): PlayerCulture {
  const venues = indexOf(CULTURE_DEMO_VENUES.map((v) => v.name));
  const events = indexOf(CULTURE_DEMO_EVENTS.map((e) => e.title));
  return {
    own: null,
    hz: CULTURE_LIMITS.horizonDefault,
    venues: CULTURE_DEMO_VENUES.map((v) => ({
      name: v.name,
      ...(v.capacity !== null ? { cap: v.capacity } : {}),
    })),
    events: CULTURE_DEMO_EVENTS.map((e) => ({
      t: e.title,
      ...nonEmpty('k', e.kind),
      ...nonEmpty('a', e.ageLimit),
      ...(e.durationMin !== null ? { m: e.durationMin } : {}),
    })),
    shows: cultureDemoShows(today).map((s) => {
      const code = cultureStatusCode(s.status);
      return {
        n: events.get(s.event)!,
        v: venues.get(s.venue)!,
        d: s.date,
        f: s.startTime,
        e: s.endTime,
        ...nonEmpty('p', s.price),
        ...(code > 0 ? { s: code } : {}),
        ...nonEmpty('o', s.note),
      };
    }),
    holidays: [],
  };
}

function transportBlock(): PlayerTransport {
  const stops = indexOf(TRANSPORT_DEMO_STOPS.map((s) => s.name));
  const routes = indexOf(TRANSPORT_DEMO_ROUTES.map((r) => r.name));
  return {
    own: null,
    ps: TRANSPORT_LIMITS.pageDefault,
    soon: TRANSPORT_LIMITS.soonDefault,
    hz: TRANSPORT_LIMITS.horizonDefault,
    stops: TRANSPORT_DEMO_STOPS.map((s) => ({ name: s.name })),
    routes: TRANSPORT_DEMO_ROUTES.map((r) => {
      const kind = transportKindCode(r.kind);
      return {
        name: r.name,
        ...nonEmpty('c', r.carrier),
        ...(kind > 0 ? { k: kind } : {}),
        ...nonEmpty('d', r.destination),
      };
    }),
    deps: transportDemoDepartures().map((d) => {
      const code = transportStatusCode(d.status);
      return {
        r: routes.get(d.route)!,
        s: stops.get(d.stop)!,
        ...nonEmpty('p', d.platform),
        ...(d.days > 0 ? { w: d.days } : {}),
        f: d.time,
        ...nonEmpty('a', d.arrive),
        ...(code > 0 ? { c: code } : {}),
        ...(d.delayMin !== null ? { m: d.delayMin } : {}),
        ...nonEmpty('o', d.note),
      };
    }),
    changes: [],
    holidays: [],
  };
}

/**
 * A full player state of `template` at `nowMs`, from demo data: no organization, screen, token or other tenant
 * field. The look is the default one; the player puts the theme of the link on top.
 */
export function buildPreviewState(template: PreviewTemplate, nowMs: number): PlayerState {
  const org = ORGANIZATIONS[template];
  return {
    serverTime: new Date(nowMs).toISOString(),
    organization: {
      name: org.name,
      subtitle: org.subtitle,
      logoUrl: null,
      tr: { en: org.en },
    },
    floor: null,
    look: { theme: 'blue', largeText: false },
    doctors:
      template === 'medical'
        ? PREVIEW_DOCTORS.map(([spec, specEn, name, nameEn, cabinet, floor, hours], i) => ({
            id: `demo-${i + 1}`,
            floorNumber: floor,
            spec,
            name,
            cabinet,
            hours: [...hours],
            note: '',
            isOff: false,
            tr: { en: { spec: specEn, name: nameEn } },
          }))
        : [],
    // The two built-in languages: their texts come from the catalogue of the player, so no strings travel.
    languages: [
      { code: 'uk', name: 'Українська', strings: {} },
      { code: 'en', name: 'English', strings: {} },
    ],
    langRotation: {
      langs: [...DEFAULT_LANG_ROTATION.langs],
      seconds: DEFAULT_LANG_ROTATION.seconds,
    },
    ...(template === 'education' ? { edu: educationBlock() } : {}),
    ...(template === 'sport' ? { sport: sportBlock() } : {}),
    ...(template === 'culture' ? { culture: cultureBlock(kyivMoment(nowMs).date) } : {}),
    ...(template === 'transport' ? { transport: transportBlock() } : {}),
  };
}
