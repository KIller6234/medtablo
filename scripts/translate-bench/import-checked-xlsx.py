#!/usr/bin/env python3
"""Imports the human-checked workbook into the translate-bench corpus (ADR 0057).

Usage: python3 import-checked-xlsx.py /path/to/perevirka-slovnykiv_1.xlsx
Needs openpyxl (a one-off tool, not a dependency of the repository). The workbook is opened
read-only; the sheet "Підсумок" (formulas) is ignored. Run prettier on the JSON afterwards.

Rules (owner, 2026-12-25):
- "Виправлення" filled -> it wins; empty -> the main column of THIS file, not the old corpus.
- Status is carried over as is: перевірено людиною -> verified, медичне: підтверджує лікар ->
  medical-unconfirmed, спірне: вирішує людина -> disputed. A medical item is never verified.
- Glossary rows are matched by the pair (uk, domain), never by the word alone.
- A disputed work is not imported as active: it is kept switched off (enabled: false).
"""
import json
import sys
from pathlib import Path

import openpyxl

CORPUS = Path(__file__).resolve().parent / "corpus"
DOMAINS = {
    "Медицина": "clinic",
    "Освіта": "education",
    "Спорт": "sport",
    "Транспорт": "transport",
    "Культура": "culture",
    "Медицина (поверхи)": "floor",
    "Інтерфейс табло": "ui",
}
STATUSES = {
    "перевірено людиною": "verified",
    "медичне: підтверджує лікар": "medical-unconfirmed",
    "спірне: вирішує людина": "disputed",
}
CASES = ["nom", "gen", "dat", "acc", "ins", "loc"]
SRC = "perevirka-slovnykiv_1.xlsx"


def s(v):
    return "" if v is None else str(v).strip()


def status_of(raw):
    key = s(raw)
    if key not in STATUSES:
        raise SystemExit(f"unknown status: {key!r}")
    return STATUSES[key]


def load(path):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = {}
    for name in ("Глосарій", "Міста PL", "Міста DE", "Твори", "60 фраз"):
        out[name] = [list(r) for r in wb[name].iter_rows(values_only=True)][1:]
    return out


def rd(name):
    return json.loads((CORPUS / name).read_text("utf8"))


def wr(name, data):
    (CORPUS / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf8")


def pick(main, fix):
    return (s(fix), True) if s(fix) else (s(main), False)


def import_glossary(rows):
    glossary = rd("glossary.uk.json")
    index = {(g["uk"], g["domain"]): g for g in glossary}
    seen, updated, corrected, added = set(), 0, 0, []
    for uk, en, dom, _where, st, fix, _c in rows:
        key = (s(uk), DOMAINS[s(dom)])
        assert key not in seen, f"duplicate pair {key}"
        seen.add(key)
        value, fixed = pick(en, fix)
        status = status_of(st)
        row = index.get(key)
        if row is None:
            row = {"id": f"gl-{len(glossary) + 1:03d}", "domain": key[1], "uk": key[0], "en": "", "pl": "", "de": "", "status": "draft"}
            glossary.append(row)
            index[key] = row
            added.append(key)
        row["en"] = value
        row["status"] = status
        row.pop("corrected", None)
        row.pop("enBeforeCorrection", None)  # legacy key of an earlier import
        if fixed:
            row["corrected"] = True
            corrected += 1
        updated += 1
    wr("glossary.uk.json", glossary)
    return {"updated": updated, "corrected": corrected, "added": added, "oldOnly": [k for k in index if k not in seen]}


def import_cities(pl_rows, de_rows):
    cities = rd("cities.uk.json")
    index = {c["uk"]: c for c in cities}
    stats = {}
    for lang, rows in (("pl", pl_rows), ("de", de_rows)):
        corrected = changed = 0
        for uk, main, st, fix, _c in rows:
            c = index[s(uk)]
            value, fixed = pick(main, fix)
            assert status_of(st) == "verified"
            if c[lang] != value:
                changed += 1
            c[lang] = value
            c["correctedPl" if lang == "pl" else "correctedDe"] = fixed
            corrected += fixed
        stats[lang] = {"rows": len(rows), "corrected": corrected, "changedVsOldCorpus": changed}
    for c in cities:
        c["status"] = "verified"
        c["enStatus"] = "draft"
        c["plForms"] = {k: "" for k in CASES}
        c["plForms"]["nom"] = c["pl"]
        for k in ("correctedPl", "correctedDe"):
            if not c[k]:
                del c[k]
        c["notes"] = (
            f"pl and de: checked by a person ({SRC}); the five city names decided by the owner are fixed. "
            "en: engineer draft (KMU No. 55 for Ukrainian cities). plForms: Polish case forms, only nom is filled; "
            "an empty form falls back to nom."
        )
    wr("cities.uk.json", cities)
    return stats


def import_works(rows):
    works = rd("works.uk.json")
    index = {w["uk"]: w for w in works}
    stats = {"updated": 0, "corrected": 0, "disabled": [], "notInFile": []}
    for uk, en, author, st, fix, _c in rows:
        status = status_of(st)
        w = index.get(s(uk))
        if status == "disputed":
            if w is not None:
                w["status"] = "disputed"
                w["enabled"] = False
                w["author"] = s(author)
                stats["disabled"].append(s(uk))
            continue
        value, fixed = pick(en, fix)
        w["en"] = value
        w["status"] = status
        w["author"] = s(author)
        w.pop("enabled", None)
        w.pop("corrected", None)
        if fixed:
            w["corrected"] = True
            stats["corrected"] += 1
        stats["updated"] += 1
        w["notes"] = f"en and status: checked by a person ({SRC}). enTranslit is the KMU No. 55 fallback."
    for uk in index:
        if uk not in {s(r[0]) for r in rows}:
            stats["notInFile"].append(uk)
    wr("works.uk.json", works)
    return stats


def import_references(rows):
    phrases = [p for p in rd("phrases.uk.json") if p["refKey"]]
    assert len(phrases) == len(rows) == 60
    for lang, col in (("pl", 5), ("de", 6)):
        translations, statuses = {}, {}
        for p, r in zip(phrases, rows):
            assert s(r[1]) == p["text"], p["id"]
            translations[p["id"]] = s(r[col])
            statuses[p["id"]] = status_of(r[8])
        assert all(translations.values())
        wr(
            f"reference.{lang}.interim.json",
            {
                "_meta": {
                    "lang": lang,
                    "interim": True,
                    "note": f"INTERIM (temporary) reference from the owner, sheet 60 фраз of {SRC}. NOT the translator's reference, "
                    "although the sheet says checked by a person. Every figure measured against it is preliminary (попередньо). "
                    "The final measurement and switching the language on only after the translator's file (reference.<lang>.json). "
                    "These phrases are not in the glossary and not in the model prompt.",
                    "source": f"{SRC}, sheet 60 фраз, column {'PL' if lang == 'pl' else 'DE'}",
                },
                "statuses": statuses,
                "translations": translations,
            },
        )
    return {"medicalUnconfirmed": [(p["id"], s(r[1])) for p, r in zip(phrases, rows) if status_of(r[8]) == "medical-unconfirmed"]}


def main(path):
    d = load(path)
    report = {
        "glossary": import_glossary(d["Глосарій"]),
        "cities": import_cities(d["Міста PL"], d["Міста DE"]),
        "works": import_works(d["Твори"]),
        "references": import_references(d["60 фраз"]),
    }
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
