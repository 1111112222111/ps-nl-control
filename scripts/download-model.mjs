import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const modelName = "bge-small-zh-v1.5";
export const modelDir = fileURLToPath(new URL("../apps/desktop/models/" + modelName + "/", import.meta.url));
export const modelFiles = ["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json",
  "vocab.txt", "onnx/model_quantized.onnx"];
const revision = "75c43b069aac4d136ba6bc1122f995fedcfd2781";
const sha256 = "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc";

function validate(file, data) {
  if (file.endsWith(".onnx")) {
    if (createHash("sha256").update(data).digest("hex") !== sha256) throw new Error(file + " 校验失败");
  } else if (file.endsWith(".json")) {
    const value = JSON.parse(data.toString("utf8"));
    if (!value || typeof value !== "object" || !Object.keys(value).length) throw new Error(file + " 无效");
  } else if (!data.toString("utf8").includes("[UNK]")) throw new Error("词表无效");
}

export async function verifyModel() {
  for (const file of modelFiles) validate(file, await readFile(join(modelDir, file)));
}

async function download() {
  for (const file of modelFiles) {
    const path = join(modelDir, file);
    try {
      validate(file, await readFile(path));
      continue;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    console.log("下载", file);
    const response = await fetch("https://huggingface.co/Xenova/" + modelName + "/resolve/" + revision + "/" + file,
      { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(file + " 下载失败，HTTP " + response.status);
    const data = Buffer.from(await response.arrayBuffer());
    validate(file, data);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, { flag: "wx" });
  }
  await verifyModel();
  console.log("模型校验通过", modelDir);
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) await download();
