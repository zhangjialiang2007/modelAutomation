import { AgentRuntime, resolveImg2ThingjsRoot } from "./src/index.ts";
import path from "node:path";

const root = "f:/AGENT";
const img2 = resolveImg2ThingjsRoot(root, undefined);
console.log("img2 root", img2);
const rt = new AgentRuntime(
  {
    apiKey: "x",
    baseURL: "https://example.com/v1",
    model: "m",
    skillsDir: path.join(root, "skills"),
    workspaceDir: path.join(root, ".workspace"),
    img2thingjsRoot: img2,
    img2thingjsEditorPort: 8787,
  },
  path.join(root, "data"),
);
console.log("ok", rt.img2Config);
