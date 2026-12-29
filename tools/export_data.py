#!/usr/bin/env python3
"""Export the PDRTests question base into compact JSON for the web version.

Usage: python3 tools/export_data.py <path to the PDRTests repo>

Reads src/PDRTests.Data/Seed/{parsed-exam-dataset,pdr-guide,question-clause-links}.json and the question
images from src/PDRTests.UI/Resources/Raw/questions, plus official signs and marking schemes from Raw/pdr_guide, and
writes data/*.json, img/q/* and img/s/* next to this script's repo root. Clause numbering follows ParsedDatasetSeedSource.BuildGuideClauses in PDRTests, so the numbers the AI
may cite are the same as in the app. Expert comments of the guide are NOT exported: only the official rule text.
"""
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

SIGNS_OVERVIEW = 33
SIGNS_FIRST, SIGNS_LAST = 34, 40
MARKINGS = 42


def norm_raw(raw):
    t = (raw or "").strip()
    if not t:
        return "-"
    o, c = t.count("("), t.count(")")
    if o > c:
        t += ")" * (o - c)
    return t


def code_before_quote(raw):
    idx = min([i for i in (raw.find("«"), raw.find('"'), raw.find("(")) if i > 0], default=-1)
    head = raw[:idx].strip().rstrip(".,;-–") if idx > 0 else raw
    head = re.sub(r"\s+", " ", head)
    head = re.sub(r"\s+,", ",", head)
    return head if head.strip() else raw


def format_base(raw, overview, detailed, markings):
    if overview:
        return f"Перелік знаків {raw}"
    if detailed:
        return f"Знак {code_before_quote(raw)}"
    if markings:
        return f"Розмітка {code_before_quote(raw)}"
    return raw


def make_unique(base, seen, sep_fmt):
    key = base.lower()
    if key not in seen:
        seen[key] = 1
        return base
    count = seen[key] + 1
    seen[key] = count
    cand = sep_fmt(base, count)
    while cand.lower() in seen:
        count += 1
        seen[key] = count
        cand = sep_fmt(base, count)
    seen[cand.lower()] = 1
    return cand


# Official symbols in the guide: road signs, schematic markings, traffic lights, vehicle identification signs.
# The guide's own illustrations (3D road scenes) are its publisher's artwork and are NOT exported.
SYMBOL_URL = re.compile(r"/(znaki|znaki_2022|razmetka|razmetka_2021|markup|svetofory)/([^/]+)\.(?:svg|png)$|/(vodiy[^/]*)\.(?:png|gif)$")
# Three captioned schemes still use the numbering from before 2021; the 2021 drawings replace them.
OUTDATED = {"1.14.1", "1.14.2", "1.14.3", "1.15"}


def expand_numbers(raw):
    """«5.10.1-5.10.4 «…»» → {5.10.1, 5.10.2, 5.10.3, 5.10.4}; «5.59 «…» і 5.60 «…»» → {5.59, 5.60}."""
    raw = raw or ""
    out = set(re.findall(r"\d+(?:\.\d+)+", raw))
    for a, b in re.findall(r"(\d+(?:\.\d+)+)\s*[-–]\s*(\d+(?:\.\d+)+)", raw):
        (pa, x), (pb, y) = a.rsplit(".", 1), b.rsplit(".", 1)
        if pa == pb:
            out |= {f"{pa}.{i}" for i in range(int(x), int(y) + 1)}
    return out


def number_order(name):
    return [int(p) if p.isdigit() else 0 for p in name.split(".")]


class Symbols:
    """Copies official symbols to img/s and tells which of them belong to a clause."""

    def __init__(self, raw_dir, own_markings, out_dir):
        self.raw_dir, self.out_dir, self.markings = raw_dir, out_dir, {}
        if out_dir.exists():
            shutil.rmtree(out_dir)
        out_dir.mkdir(parents=True)
        for f in sorted(own_markings.glob("*.svg")):  # schemes the guide lacks, drawn from the clause text
            shutil.copy2(f, out_dir / f"m{f.name}")
            self.markings[f.stem] = f"m{f.name}"

    def _export(self, image):
        """(kind, number or slug, exported file name) or None when the picture is not an official symbol."""
        m = SYMBOL_URL.search(image["remoteUrl"])
        src = self.raw_dir / image["localRelativePath"]
        if not m or not src.exists():
            return None
        folder, slug = m.group(1) or "znaki", m.group(2) or m.group(3)
        kind = {"razmetka": "m", "razmetka_2021": "m", "markup": "m", "svetofory": "l"}.get(folder, "")
        if folder == "razmetka" and slug in OUTDATED:
            name = f"m{slug}.png"
            return kind, slug, name
        name = f"{kind}{re.sub(r'[^A-Za-z0-9.-]', '-', slug)}{src.suffix.lower()}"
        # Plain 2021 drawings win over captioned ones of the same number.
        if not (self.out_dir / name).exists() or folder != "razmetka":
            shutil.copy2(src, self.out_dir / name)
        if kind == "m":
            self.markings[slug] = name
        return kind, slug, name

    def collect(self, guide):
        for section in guide["sections"]:
            for clause in section.get("clauses") or []:
                for image in clause.get("images") or []:
                    self._export(image)

    def of_clause(self, clause, section_number):
        found = [e for e in map(self._export, clause.get("images") or []) if e and (self.out_dir / e[2]).exists()]
        numbers = expand_numbers(clause.get("clauseNumber"))
        if section_number == MARKINGS:
            return [self.markings[n] for n in sorted(numbers, key=number_order) if n in self.markings]
        if SIGNS_OVERVIEW <= section_number <= SIGNS_LAST:
            # Only the sign itself and its variants (1.4.1 → 1.4.1…1.4.7), not the related signs the guide adds.
            groups = {n.rsplit(".", 1)[0] for n in numbers if n.count(".") == 2}
            found = [e for e in found if e[0] == "" and (e[1] in numbers or (e[1].count(".") == 2 and e[1].rsplit(".", 1)[0] in groups))]
        return list(dict.fromkeys(e[2] for e in found))


def nice_title(raw):
    t = re.sub(r"\s+", " ", raw.replace("ЩОДОКАТЕГОРІЙD1", "ЩОДО КАТЕГОРІЙ D1")).strip()
    t = t[0] + t[1:].lower()
    # Keep licence categories upper case: «… щодо категорій В1, В (загальні)».
    t = re.sub(r"(категорі[йї])\s*([^()]*)", lambda m: f"{m.group(1)} {m.group(2).strip().upper()} ", t).replace("  ", " ")
    t = t.replace(" (", " (").replace("відповільність", "відповідальність")
    t = t.replace(" и терміни", " і терміни").replace("будова і термін)", "будова і терміни)").replace("C1,C", "C1, C")
    return t.strip()


def main(src_repo: Path, out_root: Path):
    seed = src_repo / "src/PDRTests.Data/Seed"
    dataset = json.loads((seed / "parsed-exam-dataset.json").read_text("utf-8"))
    guide = json.loads((seed / "pdr-guide.json").read_text("utf-8"))
    links = json.loads((seed / "question-clause-links.json").read_text("utf-8"))["links"]

    symbols = Symbols(src_repo / "src/PDRTests.UI/Resources/Raw", Path(__file__).resolve().parent / "markings", out_root / "img/s")
    symbols.collect(guide)

    # --- clauses (same numbering as the app) ---
    clauses = []          # list of {n, s, x}
    by_key = {}           # guide key -> clause index
    seen_keys, seen_nums = {}, {}
    sections_out = []
    for section in guide["sections"]:
        num = int(section["number"])
        sections_out.append((section.get("title") or f"Розділ {num}").strip())
        overview, detailed, markings = num == SIGNS_OVERVIEW, SIGNS_FIRST <= num <= SIGNS_LAST, num == MARKINGS
        last_real, bullet = None, 0
        for clause in section.get("clauses") or []:
            idx = len(clauses)
            slug = (clause.get("slug") or "").strip() or f"item_{idx + 1}"
            gkey = make_unique(f"{section['slug']}:{slug}", seen_keys, lambda b, c: f"{b}#{c}")
            raw = norm_raw(clause.get("clauseNumber"))
            if raw == "-":
                bullet += 1
                anchor = norm_raw(clause.get("parentClauseNumber")) if (clause.get("parentClauseNumber") or "").strip() else (last_real or str(num))
                base = f"{anchor} ({bullet})"
            else:
                last_real, bullet = raw, 0
                base = format_base(raw, overview, detailed, markings)
            number = make_unique(base, seen_nums, lambda b, c: f"{b} [{c}]")
            text = (clause.get("text") or "").strip() or number
            entry = {"n": number, "s": (section.get("title") or f"Розділ {num}").strip(), "x": text, "sec": len(sections_out) - 1}
            pictures = symbols.of_clause(clause, num)
            if pictures:
                entry["img"] = pictures
            clauses.append(entry)
            by_key[gkey.lower()] = idx

    link_by_key = {l["sourceKey"].strip().lower(): l for l in links if l.get("sourceKey")}

    def short_fragment(text):
        clean = text.replace("\r", " ").replace("\n", " ").strip()
        return clean if len(clean) <= 140 else clean[:140] + "…"

    # --- topics and questions ---
    used_clauses = {}
    topics, questions = [], []
    img_src = src_repo / "src/PDRTests.UI/Resources/Raw/questions"
    img_out = out_root / "img/q"
    if img_out.exists():
        shutil.rmtree(img_out)
    img_out.mkdir(parents=True)

    linked_questions = {}  # full clause index -> question ids (theory → practice)

    def link_q(ci, qid):
        linked_questions.setdefault(ci, [])
        if qid not in linked_questions[ci]:
            linked_questions[ci].append(qid)

    def use_clause(i):
        if i not in used_clauses:
            used_clauses[i] = len(used_clauses)
        return used_clauses[i]

    for tid, topic in enumerate(dataset["topics"], start=1):
        topics.append({"id": tid, "code": topic["code"], "title": nice_title(topic["title"])})
        for q in topic["questions"]:
            opts = sorted(q["options"], key=lambda o: o["index"])
            correct = [i for i, o in enumerate(opts) if o["isCorrect"]]
            if len(correct) != 1:
                continue  # S2-02: never show incomplete questions
            imgs = []
            for im in sorted(q.get("images") or [], key=lambda x: x["index"]):
                f = img_src / im["fileName"]
                if f.exists():
                    shutil.copy2(f, img_out / im["fileName"])
                    imgs.append(im["fileName"])
            refs, non_pdr = [], False
            link = link_by_key.get(q["sourceKey"].strip().lower())
            if link and link.get("linkType", "").lower() == "non_pdr":
                non_pdr = True
            elif link and (link.get("primaryClauseKey") or "").strip().lower() in by_key:
                primary = by_key[link["primaryClauseKey"].strip().lower()]
                refs.append({"c": use_clause(primary)})
                link_q(primary, q["sourceKey"])
                seen = {primary}
                for add in link.get("additionalClauses") or []:
                    k = (add.get("clauseKey") or "").strip().lower()
                    if k not in by_key or by_key[k] in seen:
                        continue
                    ci = by_key[k]
                    seen.add(ci)
                    link_q(ci, q["sourceKey"])
                    term = (add.get("definitionTerm") or "").strip() or None
                    frag = (add.get("textFragment") or "").strip() or short_fragment(clauses[ci]["x"])
                    r = {"c": use_clause(ci)}
                    if term:
                        r["d"] = term
                    if frag:
                        r["f"] = frag
                    refs.append(r)
            item = {
                "id": q["sourceKey"],
                "t": tid,
                "n": q["number"],
                "q": q["text"].strip(),
                "o": [o["text"].strip() for o in opts],
                "a": correct[0],
            }
            if imgs:
                item["i"] = imgs
            if refs:
                item["r"] = refs
            if non_pdr:
                item["np"] = 1
            questions.append(item)

    # Only clauses that questions link to, renumbered densely.
    order = sorted(used_clauses, key=lambda i: used_clauses[i])
    out_clauses = [{k: v for k, v in clauses[i].items() if k != "sec"} for i in order]

    data_dir = out_root / "data"
    data_dir.mkdir(exist_ok=True)
    payload = {"topics": topics, "questions": questions, "clauses": out_clauses}
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    (data_dir / "base.json").write_text(text, "utf-8")
    # Full rules text for «Пошук у ПДР» and browsing by sections (official text only, no expert comments).
    pdr = {"sections": [{"t": title, "c": []} for title in sections_out]}
    for i, c in enumerate(clauses):
        item = {"n": c["n"], "x": c["x"]}
        if "img" in c:
            item["img"] = c["img"]
        if i in linked_questions:
            item["q"] = linked_questions[i]
        pdr["sections"][c["sec"]]["c"].append(item)
    pdr_text = json.dumps(pdr, ensure_ascii=False, separators=(",", ":"))
    (data_dir / "pdr.json").write_text(pdr_text, "utf-8")
    version = hashlib.sha256((text + pdr_text).encode("utf-8")).hexdigest()[:12]
    (data_dir / "version.json").write_text(json.dumps({"version": version}), "utf-8")
    print(f"topics={len(topics)} questions={len(questions)} clauses={len(out_clauses)} "
          f"images={len(list(img_out.iterdir()))} base.json={len(text.encode()) // 1024} KB pdr.json={len(pdr_text.encode()) // 1024} KB version={version}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]), Path(__file__).resolve().parent.parent)
