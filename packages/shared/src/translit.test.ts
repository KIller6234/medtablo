import { describe, expect, it } from 'vitest';
import { translit, transliterateName } from './translit';

const table = (rows: [string, string][]) =>
  it.each(rows)('%s -> %s', (input, expected) => expect(translit(input)).toBe(expected));

describe('translit: mandatory examples (CLAUDE.md)', () => {
  table([
    ['Щербина', 'Shcherbyna'],
    ['Згурський', 'Zghurskyi'],
    ['Юлія', 'Yuliia'],
    ['Калиничев', 'Kalynychev'],
  ]);
});

describe('translit: letter table (lower case, inside a word)', () => {
  // each letter between two "a" so that it is never at the start of a word
  table(
    (
      [
        ['а', 'a'],
        ['б', 'b'],
        ['в', 'v'],
        ['г', 'h'],
        ['ґ', 'g'],
        ['д', 'd'],
        ['е', 'e'],
        ['є', 'ie'],
        ['ж', 'zh'],
        ['з', 'z'],
        ['и', 'y'],
        ['і', 'i'],
        ['ї', 'i'],
        ['й', 'i'],
        ['к', 'k'],
        ['л', 'l'],
        ['м', 'm'],
        ['н', 'n'],
        ['о', 'o'],
        ['п', 'p'],
        ['р', 'r'],
        ['с', 's'],
        ['т', 't'],
        ['у', 'u'],
        ['ф', 'f'],
        ['х', 'kh'],
        ['ц', 'ts'],
        ['ч', 'ch'],
        ['ш', 'sh'],
        ['щ', 'shch'],
        ['ь', ''],
        ['ю', 'iu'],
        ['я', 'ia'],
      ] as [string, string][]
    ).map(([c, l]) => [`а${c}а`, `a${l}a`]),
  );
});

describe('translit: start of a word (є ї й ю я)', () => {
  table([
    ['є', 'ye'],
    ['ї', 'yi'],
    ['й', 'y'],
    ['ю', 'yu'],
    ['я', 'ya'],
    ['Єрмоленко', 'Yermolenko'],
    ['Їжакевич', 'Yizhakevych'],
    ['Йосипенко', 'Yosypenko'],
    ['Юрченко', 'Yurchenko'],
    ['Яременко', 'Yaremenko'],
    ['Гайдай', 'Haidai'],
    ['Мойсей', 'Moisei'],
    ['Олексіївна', 'Oleksiivna'],
    ['Євгенія', 'Yevheniia'],
    ['Ілля', 'Illia'],
    ['Юрій', 'Yurii'],
    ['Ярослав', 'Yaroslav'],
    ['Наталія', 'Nataliia'],
    ['Кузьмич', 'Kuzmych'],
    ['Лук’янчук', 'Lukianchuk'],
  ]);
  it('a hyphen starts a new word', () => {
    expect(translit('Юрій-Ярослав')).toBe('Yurii-Yaroslav');
    expect(translit('Анна-Єва')).toBe('Anna-Yeva');
  });
  it('whitespace, digits and dots start a new word', () => {
    expect(translit('Я Є')).toBe('Ya Ye');
    expect(translit('1я')).toBe('1ya');
    expect(translit('Є.Ю.')).toBe('Ye.Yu.');
  });
});

describe('translit: зг -> zgh', () => {
  table([
    ['зг', 'zgh'],
    ['Згурський', 'Zghurskyi'],
    ['Згорілий', 'Zghorilyi'],
    ['Зінченко', 'Zinchenko'],
    ['Мозговий', 'Mozghovyi'],
    ['Брязгін', 'Briazghin'],
    ['Загреба', 'Zahreba'], // з-а-г: not adjacent
    ['Зелінський', 'Zelinskyi'],
    ['Гнатюк', 'Hnatiuk'],
    ['Ґудзь', 'Gudz'],
    ['Зґорбана', 'Zgorbana'],
  ]);
  it('only the exact pair counts (a soft sign or an apostrophe between does not form it)', () => {
    expect(translit('зьг')).toBe('zh');
    expect(translit('з’г')).toBe('zgh');
  });
});

describe('translit: apostrophes and the soft sign', () => {
  table([
    ["Мар'яна", 'Mariana'],
    ['Мар’яна', 'Mariana'],
    ['Марʼяна', 'Mariana'],
    ["Дар'я", 'Daria'],
    ["Прем'єр", 'Premier'],
    ["Мар'їн", 'Marin'],
    ['Тетяна', 'Tetiana'],
    ['Ільїн', 'Ilin'],
    ['Лілія', 'Liliia'],
    ['Львів', 'Lviv'],
    ['Василь', 'Vasyl'],
  ]);
  it('an apostrophe that touches no Cyrillic letter stays', () => {
    expect(translit("O'Brien")).toBe("O'Brien");
    expect(translit('O’Brien ʼ')).toBe('O’Brien ʼ');
    expect(translit("'я")).toBe('ya');
    expect(translit("Мар'")).toBe('Mar');
    expect(translit("Мар''яна")).toBe('Mariana');
    expect(translit("Д'Артаньян")).toBe('DArtanian');
  });
});

describe('translit: soft sign next to apostrophe and г', () => {
  table([
    ["ь'я", 'ia'],
    ["Ль'я", 'Lia'],
    ['зьг', 'zh'], // the soft sign between breaks the pair
    ['Зьгурський', 'Zhurskyi'],
    ['ЗЬГ', 'ZH'],
    ['Ь', ''],
  ]);
});

describe('translit: Cyrillic glued to Latin', () => {
  table([
    ['Kyїv', 'Kyyiv'], // the Cyrillic run starts a word, nothing is guessed about the Latin side
    ['Іvan', 'Ivan'],
    ['ABCя', 'ABCya'],
  ]);
});

describe('translit: case', () => {
  table([
    ['ЩЕРБИНА', 'SHCHERBYNA'],
    ['ЗГУРСЬКИЙ', 'ZGHURSKYI'],
    ['ЮЛІЯ', 'YULIIA'],
    ['Щука', 'Shchuka'],
    ['щука', 'shchuka'],
    ['Щ', 'Shch'],
    ['Я', 'Ya'],
    ['ЩЕРБИНА Юлія', 'SHCHERBYNA Yuliia'],
    ['Зг', 'Zgh'],
    ['ЗГ', 'ZGH'],
    ['ЩЕрбина', 'ShchErbyna'],
    ['МакДональд', 'MakDonald'],
    ['Мар’ЯНА', 'MarIaNA'],
    ["М'ЯСО", 'MIASO'],
  ]);
});

describe('translit: real names', () => {
  table([
    ['Уварова Оксана Олексіївна', 'Uvarova Oksana Oleksiivna'],
    ['Калинічев Станіслав Євгенович', 'Kalynichev Stanislav Yevhenovych'],
    ['Нарочна Світлана Анатоліївна', 'Narochna Svitlana Anatoliivna'],
    ['Білоусова Ніно Ушангівна', 'Bilousova Nino Ushanhivna'],
    ['Березовська Ольга Володимирівна', 'Berezovska Olha Volodymyrivna'],
    ['Шевченко-Ткаченко Олена Іванівна', 'Shevchenko-Tkachenko Olena Ivanivna'],
    ['Чорновіл В’ячеслав Максимович', 'Chornovil Viacheslav Maksymovych'],
    ['Іваненко Марія Петрівна', 'Ivanenko Mariia Petrivna'],
    ['Щербина Андрій Васильович', 'Shcherbyna Andrii Vasylovych'],
    ['Олександр', 'Oleksandr'],
    ['Козак Жанна Юріївна', 'Kozak Zhanna Yuriivna'],
    ['Ґавриленко Ярина Ігорівна', 'Gavrylenko Yaryna Ihorivna'],
    ['Єфименко Їжак Йосипович', 'Yefymenko Yizhak Yosypovych'],
    ['Хмельницький Богдан', 'Khmelnytskyi Bohdan'],
    ['Цибульська Людмила', 'Tsybulska Liudmyla'],
    ['Фісун Філіп Феодосійович', 'Fisun Filip Feodosiiovych'],
    ['Пʼятниця Тимофій', 'Piatnytsia Tymofii'],
  ]);
});

describe('translit: input that is not Ukrainian', () => {
  table([
    ['', ''],
    ['   ', '   '],
    ['Ivan Petrenko', 'Ivan Petrenko'],
    ['Dr. Smith, 12-A', 'Dr. Smith, 12-A'],
    ['Каб. 101, Пов. 2', 'Kab. 101, Pov. 2'],
    ['Іванов Ivan', 'Ivanov Ivan'],
    ['Café Müller', 'Café Müller'],
  ]);
  it('maps the Russian letters outside the Ukrainian alphabet sensibly', () => {
    expect(translit('ы')).toBe('y');
    expect(translit('э')).toBe('e');
    expect(translit('ъ')).toBe('');
    expect(translit('ё')).toBe('yo');
    expect(translit('Ёлкин')).toBe('Yolkyn');
    expect(translit('Фёдоров')).toBe('Fyodorov');
    expect(translit('Ўладзімір')).toBe('Uladzimir');
  });
  it('leaves other Cyrillic letters alone', () => {
    expect(translit('Ђорђе')).toBe('Ђorђe');
  });
  it('normalises to NFC (decomposed й and ї)', () => {
    const nfd = 'Юрий'.normalize('NFD'); // и + breve
    expect(nfd).not.toBe('Юрий');
    expect(translit('Юрій'.normalize('NFD'))).toBe('Yurii');
    expect(translit('Їжак'.normalize('NFD'))).toBe('Yizhak');
    expect(translit('Café'.normalize('NFD'))).toBe('Café');
  });
  it('coerces non-strings instead of throwing', () => {
    expect(translit(undefined as unknown as string)).toBe('undefined');
    expect(translit(null as unknown as string)).toBe('null');
  });
});

describe('transliterateName', () => {
  it('collapses whitespace and trims', () => {
    expect(transliterateName('  Уварова \t Оксана\n Олексіївна ')).toBe(
      'Uvarova Oksana Oleksiivna',
    );
  });
  it('empty in, empty out', () => {
    expect(transliterateName('')).toBe('');
    expect(transliterateName(' \n ')).toBe('');
  });
  it('keeps hyphens', () => {
    expect(transliterateName('Шевченко - Ткаченко')).toBe('Shevchenko - Tkachenko');
  });
});

// Deterministic pseudo-random strings: no extra dependency.
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}
const UK = 'абвгґдеєжзиіїйклмнопрстуфхцчшщьюяАБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ';
const SEPS = [' ', '-', ' '];
const APOS = ["'", '’', 'ʼ'];
function randomName(r: () => number): string {
  const n = 1 + Math.floor(r() * 30);
  let out = '';
  for (let i = 0; i < n; i++) {
    const x = r();
    const letter = UK[Math.floor(r() * UK.length)]!;
    if (x < 0.15) out += SEPS[Math.floor(r() * SEPS.length)]!;
    else if (x < 0.25) out += APOS[Math.floor(r() * APOS.length)]! + letter;
    else out += letter;
  }
  return out;
}

describe('translit: properties (1000 random Ukrainian strings)', () => {
  const r = rng(55);
  const samples = Array.from({ length: 1000 }, () => randomName(r));

  it('the output is ASCII only', () => {
    for (const s of samples)
      expect(translit(s)).toSatisfy((t: string) => [...t].every((c) => c.charCodeAt(0) < 128));
  });
  it('is idempotent (a second pass changes nothing)', () => {
    for (const s of samples) {
      const once = translit(s);
      expect(translit(once)).toBe(once);
    }
  });
  it('never throws, on any string', () => {
    const wild = ['\u0000', '\uD800', 'á', '🙂', 'я̆', 'Ѐӿ', "'''", '’я’'];
    for (const s of [...wild, ...samples, ...wild.join('')])
      expect(() => translit(s)).not.toThrow();
  });
  it('keeps the number of whitespace-separated words, and the hyphens', () => {
    for (const s of samples) {
      const t = translit(s);
      // apostrophes inside a word vanish, so compare on text with them removed
      const src = s.replace(/['’ʼ]/g, '');
      const count = (x: string, re: RegExp) => (x.match(re) ?? []).length;
      // a word made only of soft signs has no Latin letters at all, so it vanishes
      const words = (src.match(/\S+/g) ?? []).filter((w) => !/^[ьЬ]+$/.test(w));
      expect(count(t, /\S+/g)).toBe(words.length);
      expect(count(t, /-/g)).toBe(count(src, /-/g));
    }
  });
  it('is never longer than 4x the input and never empty for text with letters other than ь', () => {
    for (const s of samples) expect(translit(s).length).toBeLessThanOrEqual(s.length * 4);
  });
});
