from pathlib import Path

p = Path(r"f:\AGENT\packages\runtime\src\img2thingjs\service.ts")
text = p.read_text(encoding="utf-8")

old = """function ensureListThumbUrl(
  root: string,
  caseName: string,
  srcRelWithinCase: string,
  maxEdge = 480,
): string | null {
  const dir = caseDir(root, caseName);"""
new = """function ensureListThumbUrl(
  root: string,
  userId: string,
  caseName: string,
  srcRelWithinCase: string,
  maxEdge = 480,
): string | null {
  const dir = caseDir(root, caseName, userId);"""
if old not in text:
    raise SystemExit("ensureListThumbUrl head not found")
text = text.replace(old, new, 1)
text = text.replace(
    "return publicCaseFileUrl(caseName, srcRel, st.mtimeMs);",
    "return publicCaseFileUrl(userId, caseName, srcRel, st.mtimeMs);",
)
text = text.replace(
    """  return publicCaseFileUrl(
    caseName,
    thumbRel,
    fs.statSync(thumbFull).mtimeMs,
  );
}""",
    """  return publicCaseFileUrl(
    userId,
    caseName,
    thumbRel,
    fs.statSync(thumbFull).mtimeMs,
  );
}""",
    1,
)

old = """function resolveCaseThumb(
  root: string,
  dir: string,
  caseName: string,
  preferredPass: string | null,
):"""
new = """function resolveCaseThumb(
  root: string,
  dir: string,
  userId: string,
  caseName: string,
  preferredPass: string | null,
):"""
text = text.replace(old, new, 1)

text = text.replace(
    """        thumbUrl: ensureListThumbUrl(
          root,
          caseName,
          `renders/${pass}.png`,
          640,
        ),""",
    """        thumbUrl: ensureListThumbUrl(
          root,
          userId,
          caseName,
          `renders/${pass}.png`,
          640,
        ),""",
)
text = text.replace(
    """        thumbUrl: ensureListThumbUrl(
          root,
          caseName,
          `renders/${pngs[0].f}`,
          640,
        ),""",
    """        thumbUrl: ensureListThumbUrl(
          root,
          userId,
          caseName,
          `renders/${pngs[0].f}`,
          640,
        ),""",
)
text = text.replace(
    """      thumbUrl: ensureListThumbUrl(root, caseName, "reference.png", 640),""",
    """      thumbUrl: ensureListThumbUrl(root, userId, caseName, "reference.png", 640),""",
)

old = """function listCaseReferenceUrls(
  root: string,
  dir: string,
  caseName: string,
): string[] {"""
new = """function listCaseReferenceUrls(
  root: string,
  dir: string,
  userId: string,
  caseName: string,
): string[] {"""
text = text.replace(old, new, 1)
text = text.replace(
    """    const u = ensureListThumbUrl(root, caseName, "reference.png", 160);""",
    """    const u = ensureListThumbUrl(root, userId, caseName, "reference.png", 160);""",
)
text = text.replace(
    """        const u = ensureListThumbUrl(root, caseName, `references/${f}`, 160);""",
    """        const u = ensureListThumbUrl(root, userId, caseName, `references/${f}`, 160);""",
)

p.write_text(text, encoding="utf-8")
print("ok thumbs")
