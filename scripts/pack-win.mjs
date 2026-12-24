import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const root = resolve(".");
const stage = join(root, ".pack-stage");
const outDir = join(root, "release");

async function main() {
  await rm(stage, { recursive: true, force: true });
  await mkdir(join(stage, "node_modules", "@ps", "protocol"), { recursive: true });
  await mkdir(join(stage, "node_modules", "ws"), { recursive: true });

  await cp(join(root, "apps", "desktop", "dist"), join(stage, "dist"), { recursive: true });
  await cp(join(root, "packages", "protocol", "package.json"), join(stage, "node_modules", "@ps", "protocol", "package.json"));
  await cp(join(root, "packages", "protocol", "dist"), join(stage, "node_modules", "@ps", "protocol", "dist"), { recursive: true });
  await cp(join(root, "node_modules", "ws"), join(stage, "node_modules", "ws"), { recursive: true });

  const pkg = {
    name: "ps-nl-control",
    productName: "PS 指令",
    version: "1.0.0",
    description: "自然语言控制 Adobe Photoshop 2026",
    main: "dist/main/index.js",
    dependencies: {
      "@ps/protocol": "1.0.0",
      "ws": "8.21.3"
    }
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
