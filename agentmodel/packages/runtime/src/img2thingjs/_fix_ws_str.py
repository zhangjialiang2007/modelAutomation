from pathlib import Path
p = Path(r"f:\AGENT\packages\runtime\src\img2thingjs\tools.ts")
t = p.read_text(encoding="utf-8")
needle = "workspace/${name}/${rel}"
repl = "${workspaceCaseRel(requireUserId(ctx), name)}/${rel}"
print("count", t.count(needle))
t = t.replace(needle, repl)
p.write_text(t, encoding="utf-8")
print("after", t.count(needle))
