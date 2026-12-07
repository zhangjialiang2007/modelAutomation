from pathlib import Path
import re

p = Path(r"f:\AGENT\packages\runtime\src\img2thingjs\tools.ts")
text = p.read_text(encoding="utf-8")

# update imports
text = text.replace(
    """  afterFactoryWrite,
  beginCaseContinue,
  captureCasePreview,
  caseDir,
  ensureInsideRoot,
  getContinueBundle,
  inspectFactory,
  listCases,
  readCanonicalSkill,
  runCli,
  runGeometryHygiene,
  startEditor,
} from "./service";""",
    """  afterFactoryWrite,
  assertUserId,
  beginCaseContinue,
  captureCasePreview,
  caseDir,
  ensureInsideRoot,
  getContinueBundle,
  inspectFactory,
  listCases,
  readCanonicalSkill,
  runCli,
  runGeometryHygiene,
  startEditor,
  workspaceCaseRel,
} from "./service";""",
)

helper = '''
function requireUserId(ctx: { img2UserId?: string }): string {
  if (!ctx.img2UserId) {
    throw new Error("缺少登录用户（img2UserId）。请重新登录后再试。");
  }
  return assertUserId(ctx.img2UserId);
}

'''

if "function requireUserId" not in text:
    text = text.replace(
        "function requireImg2(ctx: { img2thingjsRoot?: string }): string {",
        helper + "function requireImg2(ctx: { img2thingjsRoot?: string }): string {",
    )

# listCases
text = text.replace(
    "return JSON.stringify(listCases(root), null, 2);",
    "return JSON.stringify(listCases(root, requireUserId(ctx)), null, 2);",
)

# beginCaseContinue / getContinueBundle patterns - replace caseDir(root, name) with 3-arg
# Use regex for caseDir(root, X) -> caseDir(root, X, user) when user is in scope

# Simpler: replace common patterns in execute bodies by injecting user at start of each tool that uses case

# Global replace for tools that have `const name =` and caseDir
text = text.replace("caseDir(root, name)", "caseDir(root, name, requireUserId(ctx))")
text = text.replace("caseDir(root, caseName)", "caseDir(root, caseName, requireUserId(ctx))")

# Fix double requireUserId if any
text = text.replace(
    "caseDir(root, name, requireUserId(ctx), requireUserId(ctx))",
    "caseDir(root, name, requireUserId(ctx))",
)

# workspace/${name} -> workspaceCaseRel
text = text.replace("`workspace/${name}/", "`${workspaceCaseRel(requireUserId(ctx), name)}/")
text = text.replace("`workspace/${name}`", "workspaceCaseRel(requireUserId(ctx), name)")
text = text.replace(
    '`--workspace`,\n        `workspace/${name}`',
    '`--workspace`,\n        workspaceCaseRel(requireUserId(ctx), name)',
)
text = text.replace(
    '"--workspace",\n        `workspace/${name}`',
    '"--workspace",\n        workspaceCaseRel(requireUserId(ctx), name)',
)
text = text.replace(
    '["--workspace", `workspace/${name}`',
    '["--workspace", workspaceCaseRel(requireUserId(ctx), name)',
)
text = text.replace(
    "`workspace/${name}/reviews/facade-params.json`",
    "`${workspaceCaseRel(requireUserId(ctx), name)}/reviews/facade-params.json`",
)

# beginCaseContinue calls
text = re.sub(
    r"beginCaseContinue\(\{\s*root,\s*caseName:\s*name,",
    "beginCaseContinue({\n        root,\n        userId: requireUserId(ctx),\n        caseName: name,",
    text,
)
text = re.sub(
    r"beginCaseContinue\(\{\s*root,\s*caseName:",
    "beginCaseContinue({\n        root,\n        userId: requireUserId(ctx),\n        caseName:",
    text,
)

# afterFactoryWrite
text = re.sub(
    r"afterFactoryWrite\(\{\s*root,\s*caseName:",
    "afterFactoryWrite({\n        root,\n        userId: requireUserId(ctx),\n        caseName:",
    text,
)
text = re.sub(
    r"afterFactoryWrite\(\{\s*\n\s*root,\s*\n\s*caseName:",
    "afterFactoryWrite({\n        root,\n        userId: requireUserId(ctx),\n        caseName:",
    text,
)

# inspectFactory(root, name) or with editor port
text = re.sub(
    r"inspectFactory\(\s*root,\s*name\s*\)",
    "inspectFactory(root, name, requireUserId(ctx))",
    text,
)
text = re.sub(
    r"inspectFactory\(\s*root,\s*name,\s*([^)]+)\)",
    r"inspectFactory(root, name, requireUserId(ctx), \1)",
    text,
)

# getContinueBundle
text = re.sub(
    r"getContinueBundle\(\s*root,\s*name\s*\)",
    "getContinueBundle(root, name, requireUserId(ctx))",
    text,
)

# captureCasePreview
text = re.sub(
    r"captureCasePreview\(\{\s*root,\s*caseName:",
    "captureCasePreview({\n        root,\n        userId: requireUserId(ctx),\n        caseName:",
    text,
)

# runGeometryHygiene
text = re.sub(
    r"runGeometryHygiene\(\s*root,\s*name\s*\)",
    "runGeometryHygiene(root, name, requireUserId(ctx))",
    text,
)

# --workspace workspace/${name}
text = text.replace(
    '"--workspace",\n          `workspace/${name}`,',
    '"--workspace",\n          workspaceCaseRel(requireUserId(ctx), name),',
)
text = text.replace(
    "`workspace/${name}`",
    "workspaceCaseRel(requireUserId(ctx), name)",
)

p.write_text(text, encoding="utf-8")
print("tools patched")
