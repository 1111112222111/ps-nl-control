import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { join, relative, resolve, sep } from "node:path";
import { modelDir, modelFiles, modelName, verifyModel } from "./download-model.mjs";

const root = resolve(".");
const stage = join(root, ".pack-stage");
const outDir = join(root, "release");
const desktop = join(root, "apps", "desktop");
const metadata = async dir => JSON.parse(await readFile(join(dir, "package.json"), "utf8"));

// 保留 npm 的提升和嵌套关系，复制生产依赖及本机已安装的可选原生包。
const copied = new Set();
async function copyRuntime(from, name, optional = false) {
  const paths = createRequire(join(from, "package.json")).resolve.paths(name);
  const src = paths.map(dir => join(dir, name)).find(dir =>
    dir.startsWith(root + sep) && existsSync(join(dir, "package.json")));
  if (!src) {
    if (optional) return;
    throw new Error("缺少运行依赖 " + name + "，请先运行 npm install");
  }
  if (copied.has(src)) return;
  copied.add(src);
  const dest = join(stage, relative(src.startsWith(desktop + sep) ? desktop : root, src));
  await cp(src, dest, { recursive: true, filter: file => file !== join(src, "node_modules") });
  const pkg = await metadata(src);
  const extras = pkg.optionalDependencies ?? {};
  for (const dep of Object.keys({ ...pkg.dependencies, ...extras }))
    await copyRuntime(src, dep, Object.hasOwn(extras, dep));
}

async function main() {
  await verifyModel().catch(error => {
    throw new Error("内置模型缺失或无效，请检查后运行 node scripts/download-model.mjs", { cause: error });
  });
  const { dependencies } = await metadata(desktop);
  await rm(stage, { recursive: true, force: true });
  await mkdir(join(stage, "node_modules", "@ps", "protocol"), { recursive: true });

  await cp(join(root, "apps", "desktop", "dist"), join(stage, "dist"), { recursive: true });
  await cp(join(root, "packages", "protocol", "package.json"), join(stage, "node_modules", "@ps", "protocol", "package.json"));
  await cp(join(root, "packages", "protocol", "dist"), join(stage, "node_modules", "@ps", "protocol", "dist"), { recursive: true });
  for (const name of Object.keys(dependencies)) {
    if (name !== "@ps/protocol") await copyRuntime(desktop, name);
  }
  // 在生成便携包前检查 CommonJS 入口和 ONNX 原生绑定能否加载。
  const staged = createRequire(join(stage, "package.json"));
  const entry = staged.resolve("@huggingface/transformers");
  const ort = createRequire(entry).resolve("onnxruntime-node");
  if (![entry, ort].every(file => file.startsWith(stage + sep))) throw new Error("推理依赖未完整打包");
  staged(entry);
  staged(ort);

  const pkg = {
    name: "ps-nl-control",
    productName: "PS 指令",
    version: "1.0.0",
    description: "自然语言控制 Adobe Photoshop 2026",
    main: "dist/main/index.js",
    dependencies
  };
  await writeFile(join(stage, "package.json"), JSON.stringify(pkg, null, 2));

  const config = {
    appId: "com.psnl.control",
    productName: "PS 指令",
    directories: {
      app: stage,
      output: outDir
    },
    files: ["package.json", "dist/**/*", "node_modules/**/*"],
    asar: true,
    asarUnpack: ["**/node_modules/onnxruntime-node/bin/**", "**/*.node", "**/*.dll"],
    extraResources: [{ from: modelDir, to: "models/" + modelName, filter: modelFiles }],
    electronVersion: "33.4.11",
    electronDist: join(root, "node_modules", "electron", "dist"),
    win: {
      icon: join(root, "apps", "desktop", "assets", "icon.ico"),
      target: [{ target: "portable", arch: ["x64"] }],
      signAndEditExecutable: true,
      signExecutable: false
    },
    portable: {
      artifactName: "PS-NL-Control-1.0.0-portable.exe"
    }
  };
  const cfgPath = join(stage, "electron-builder.json");
  await writeFile(cfgPath, JSON.stringify(config, null, 2));

  const bin = join(root, "node_modules", ".bin", process.platform === "win32" ? "electron-builder.cmd" : "electron-builder");
  const result = spawnSync(bin, ["--win", "portable", "--config", cfgPath], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" }
  });

  await rm(stage, { recursive: true, force: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log("Packaged successfully ->", join(outDir, "PS-NL-Control-1.0.0-portable.exe"));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
