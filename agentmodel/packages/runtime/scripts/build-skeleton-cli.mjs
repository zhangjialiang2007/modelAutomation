import fs from "node:fs/promises";
import { buildSkeletonFromDescription } from "../src/skeleton/index.ts";

const [inputPath, outputPath] = process.argv.slice(2);
if (!inputPath || !outputPath) {
  console.error("用法: build-skeleton-cli.mjs <input.json> <output.glb>");
  process.exit(1);
}

try {
  const request = JSON.parse(await fs.readFile(inputPath, "utf8"));
  const result = await buildSkeletonFromDescription({ ...request, outputFormat: "glb" });
  if (!result.glb) throw new Error("构建结果缺少 GLB 数据");
  await fs.writeFile(outputPath, Buffer.from(result.glb));
  console.log(JSON.stringify(result.report));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
