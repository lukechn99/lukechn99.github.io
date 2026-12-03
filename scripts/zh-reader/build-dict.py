"""Convert CC-CEDICT (MDBG's cedict_ts.u8, its .zip, or the cedict-json package's cedict.json) into a compact TSV for the reader: word \t readings
Each reading: pinyin|def1; def2   readings joined by \x1e (record separator)."""
import json, re, sys, gzip

src, out = sys.argv[1], sys.argv[2]
def load(path):
    """Entries as dicts with traditional, simplified, pinyin, english."""
    if path.endswith(".json"):
        return json.load(open(path, encoding="utf-8"))
    if path.endswith(".zip"):
        import zipfile
        with zipfile.ZipFile(path) as z:
            text = z.read(next(n for n in z.namelist() if n.endswith(".u8"))).decode("utf-8")
    else:
        text = open(path, encoding="utf-8").read()
    out = []
    for line in text.splitlines():
        m = re.match(r"(\S+) (\S+) \[([^\]]*)\] /(.*)/\s*$", line)
        if m:
            out.append({"traditional": m.group(1), "simplified": m.group(2), "pinyin": m.group(3),
                        "english": [d for d in m.group(4).split("/") if d]})
    return out

data = load(src)

TONES = {"a": "āáǎàa", "e": "ēéěèe", "i": "īíǐìi", "o": "ōóǒòo", "u": "ūúǔùu", "ü": "ǖǘǚǜü"}

def syl(s):
    m = re.fullmatch(r"([A-Za-zü:]+)([1-5])", s)
    if not m:
        return s.replace("u:", "ü")
    base, t = m.group(1).replace("u:", "ü").replace("v", "ü"), int(m.group(2))
    low = base.lower()
    if "a" in low: i = low.index("a")
    elif "e" in low: i = low.index("e")
    elif "ou" in low: i = low.index("o")
    else:
        i = max((j for j, c in enumerate(low) if c in "iouü"), default=-1)
        if i < 0: return base
    c = low[i]
    mark = TONES[c][t - 1]
    if base[i].isupper(): mark = mark.upper()
    return base[:i] + mark + base[i + 1:]

def pinyin(p):
    return " ".join(syl(s) for s in p.split())

entries = {}
for e in data:
    py = pinyin(e["pinyin"])
    defs = [d for d in e["english"] if not d.startswith("variant of") or len(e["english"]) == 1]
    defs = "; ".join(defs or e["english"])
    # "個|个[ge4]" -> "个 [gè]" ; "个[ge4]" -> "个 [gè]"
    defs = re.sub(r"(?:[^\s|\[;,:]+\|)?([^\s|\[;,:]+)\[([^\]]+)\]", lambda m: f"{m.group(1)} [{pinyin(m.group(2))}]", defs)
    for w in {e["simplified"], e["traditional"]}:
        lst = entries.setdefault(w, [])
        r = f"{py}|{defs}"
        if r not in lst:
            lst.append(r)

# Common (lowercase) readings before proper-noun readings such as surnames.
for lst in entries.values():
    minor = re.compile(r"\|(?:(?:old |archaic |Japanese )?variant of|used in|see )")
    lst.sort(key=lambda r: (r[:1].isupper(), bool(minor.search(r))))

with open(out, "w", encoding="utf-8") as f:
    for w in sorted(entries):
        f.write(w + "\t" + "\x1e".join(entries[w]).replace("\t", " ").replace("\n", " ") + "\n")

raw = open(out, "rb").read()
print(len(entries), "headwords", len(raw) // 1024, "KB raw", len(gzip.compress(raw)) // 1024, "KB gz")
