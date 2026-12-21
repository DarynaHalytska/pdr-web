#!/usr/bin/env python3
"""Export the PDRTests question base into compact JSON for the web version.

Usage: python3 tools/export_data.py <path to the PDRTests repo>

Reads src/PDRTests.Data/Seed/{parsed-exam-dataset,pdr-guide,question-clause-links}.json and the question
images from src/PDRTests.UI/Resources/Raw/questions, and writes data/*.json and img/q/* next to this script's
repo root. Clause numbering follows ParsedDatasetSeedSource.BuildGuideClauses in PDRTests, so the numbers the AI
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


def sign_images(number):
    """Public-domain pictures of Ukrainian road signs on Wikimedia Commons («UA road sign 1.8.svg»).

    Returns hashed upload paths («a/ab/UA_road_sign_1.8.svg») for every sign number in a clause like
    «Знак 1.3.1, 1.3.2»; the app builds thumbnail URLs from them and hides any picture Commons does not have.
    """
    if not (number.startswith("Знак ") or number.startswith("Перелік знаків ")):
        return []
    plain = re.sub(r"\s*\[\d+\]$", "", number)
    paths = []
    # Sign numbers start with the group 1–7; «Знак 34.42» is a section note, not a sign.
    for num in [n for n in re.findall(r"\d+(?:\.\d+)+", plain) if n.split(".")[0] in "1234567"][:3]:
        name = f"UA_road_sign_{num}.svg"
        h = hashlib.md5(name.encode("utf-8")).hexdigest()
        paths.append(f"{h[0]}/{h[:2]}/{name}")
    return paths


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
            if sign_images(number):
                entry["img"] = sign_images(number)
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
