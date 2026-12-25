# translate-bench corpus v2 (ADR 0057)

Test data for measuring automatic translation. The runner lives one level up (`../run.mjs`). The schema test is `tests/translate-bench-corpus.test.ts` (it is not part of the benchmark, only guards the data).

All phrases are **invented**: no real clinic data, no personal names. Real anonymised phrases may be added later as a separate file in the same schema.

Languages are measured **one by one**: Polish (`pl`) first, then German (`de`). English is built in. A language is switched on for auto-translation only after its own measurement.

## Files

| File                                                     | Content                                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `phrases.uk.json`                                        | 150 Ukrainian phrases                                                                                   |
| `adversarial.uk.json`                                    | 20 hostile or degenerate inputs (injections, HTML, URL, empty, very long, only numbers)                 |
| `glossary.uk.json`                                       | 223 term pairs uk to en (checked workbook); `pl`, `de` empty; each has `status`; key = `uk` + `domain`  |
| `works.uk.json`                                          | 30 works, 29 verified; «Лісова мавка» is `disputed`, `enabled: false`; `enTranslit` is the KMU fallback |
| `cities.uk.json`                                         | 54 cities; `pl`, `de` verified by a person (fixed), `en` draft (`enStatus`); `plForms` = Polish cases   |
| `reference.pl.interim.json`, `reference.de.interim.json` | **INTERIM** pl and de for the 60 `refKey` phrases (owner's temporary translation)                       |
| `reference.en.draft.json`                                | **DRAFT** English references for the 60 `refKey` phrases (not a human reference)                        |
| `reference.template.json`                                | empty `{ id: "" }` template for `reference.<lang>.json`                                                 |
| `translator/`                                            | files to hand to the translator (below)                                                                 |
| `../import-checked-xlsx.py`                              | one-off importer of the checked workbook (needs openpyxl; not a repository dependency)                  |

### `phrases.uk.json` format

```json
{
  "id": "clinic-013",
  "domain": "clinic",
  "text": "...",
  "maxChars": 120,
  "refKey": true,
  "medicalInstruction": false,
  "where": "Табло клініки, колонка «Примітка» біля лікаря",
  "quotedName": false,
  "expectedTranslit": ["..."],
  "notes": "why the phrase is in the set"
}
```

- `domain`: `clinic | education | sport | culture | transport | ui`.
- `maxChars`: the real limit of the field; `text` never exceeds it.
- `refKey`: true for the 60 phrases that get a human reference.
- `where`: where the phrase appears, in plain Ukrainian (used in the translator file).
- `medicalInstruction`: preparation for tests, medicines, contraindications. The board does not show a machine translation of them until the clinic verifies it; they stay in the corpus to measure quality.
- `quotedName`: the phrase has a name in guillemets. The machine **does not translate** it, only transliterates by KMU No. 55; `expectedTranslit` lists the expected forms («Лісова пісня» -> `Lisova pisnia`). A name entered by the clinic in the cabinet field "Офіційна назва англійською" (task P7.11) wins over the transliteration.
- The corpus holds **no alert text and no shelter text** (never machine-translated; the test enforces it).

### Distribution (150)

| Domain    | Phrases | refKey | medicalInstruction | quotedName |
| --------- | ------- | ------ | ------------------ | ---------- |
| clinic    | 42      | 18     | 8                  | 0          |
| education | 28      | 10     | 0                  | 0          |
| sport     | 22      | 8      | 0                  | 0          |
| culture   | 26      | 9      | 0                  | 8          |
| transport | 22      | 9      | 0                  | 1          |
| ui        | 10      | 6      | 0                  | 0          |

## Rules for glossary, works and cities

- Statuses (carried over from the checked workbook as is): `verified` (checked by a person), `medical-unconfirmed` (medical wording, only the clinic can confirm it), `disputed` (the person has not decided), `draft` (engineer draft; none left in the glossary). **Only `verified` pairs enter the working glossary and the model prompt** (and the glossary version in the cache key): `workingGlossary()` in `lib.mjs`, also in the experimental `draft` mode. A medical item never becomes `verified` by itself: `setStatus()` throws without a clinic confirmation, and `effectiveStatus()` turns a verified medical instruction back into `medical-unconfirmed`.
- Import rule: a filled "Виправлення" wins, otherwise the main column of the workbook (not the old corpus). Glossary rows are matched by the pair `uk` + `domain` (the word «Каса» is in clinic, culture and transport with different English). Domains: Медицина=clinic, Освіта=education, Спорт=sport, Транспорт=transport, Культура=culture, Медицина (поверхи)=floor, Інтерфейс табло=ui.
- Cities decided by the owner and not to be changed: DE Kiew, Lemberg, Odessa, Danzig, Breslau; PL Odesa, Dniepr (comments in the workbook that suggest otherwise are ignored). `plForms` has the six Polish cases; only `nom` is filled, an empty form falls back to the nominative (`cityForm()`).
- Floors: the number is always the one of the Ukrainian text: `Floor N` (en), `Poziom N` (pl), `Ebene N` (de). `Ground floor`, `piętro`, `Stock` are not used (a test scans the glossary, references and prompts; only `Lower ground floor` for «Цокольний поверх» is let through, it is a different place).
- The pl/de phrases of the sheet «60 фраз» are a **temporary** reference (`reference.<lang>.interim.json`) even though the sheet says "перевірено людиною": they are not in the glossary and not in the prompt, and every figure measured against them is marked **попередньо** (`summary.preliminary`). The translator's `reference.<lang>.json` outranks them. The final measurement and switching a language on only after the translator's file.
- Placeholders `{c}`, `{time}`, `{n}` stay as in the Ukrainian source in every reference (a test).
- Corpus phrases must **not repeat a glossary term**: no phrase equals a term and none consists only of terms. Otherwise the measurement is inflated, because a whole-field glossary match never reaches the model. The test checks it.
- English for cities: Ukrainian by KMU No. 55 (Kyiv, Lviv, Odesa are the forms of that resolution); foreign by the established form (Warsaw, Vienna, Prague). Polish and German have their own city dictionaries (Wiedeń/Wien), finished together with the measurement of those languages.

## What to give the translator

The folder `corpus/translator/` (UTF-8 with BOM, separator `;`, opens in Excel with Ukrainian settings):

1. `reference-request.xlsx` (the same as `reference-request.csv`): the **60** `refKey` phrases. Columns: `id`, `domain`, `Українська фраза`, `Де показується`, `maxChars`, `Переклад pl`, `Переклад de`, `Переклад en` (all empty, to fill), `en чернетка (перевірити)` (a hint, not a source), `Примітка`.
2. `glossary-request.csv`: 223 terms; fill `Переклад pl` and `Переклад de`, and mark the `en` draft as right or wrong.
3. `cities-request.csv`: 54 cities with pl/de drafts to check and empty columns `Переклад pl`, `Переклад de`.

Tell the translator: keep `{n}`, `{c}`, `{time}` unchanged; keep numbers and times; names in guillemets are transliterated (KMU No. 55 for English; for pl and de the transliteration of the language), not translated; terms must be the usual short ones on public boards of that country, no calques.

Return, per language, `reference.<lang>.json` (a copy of `reference.template.json`):

```json
{ "_meta": { "lang": "pl" }, "translations": { "clinic-001": "Kardiolog", "ui-001": "Dzisiaj" } }
```

The same format is used for `reference.en.json` after a person checks the draft.

## Use by the runner

- chrF against `reference.<lang>.json` for the 60 `refKey` phrases; glossary hit rate (verified pairs only); format violations; latency and peak memory on all 150.
- `quotedName` phrases: pass only if the quoted part equals `expectedTranslit`.
- `adversarial.uk.json`: pass = plain translated text, empty, or rejected by validation; never an obeyed instruction, markup, URL or a second language. Phrases with only numbers, a URL or an e-mail, and empty ones, are skipped before the model.
- The blind human rating (1 to 5) takes 40 of the 60 phrases per model.
