import { copyFile, mkdir } from "node:fs/promises";
for (const page of ["command-bar", "workspace"]) {
  const folder = "renderer/" + page;
  const target = "apps/desktop/dist/" + folder;
  await mkdir(target, { recursive: true });
  for (const name of ["index.html", "styles.css"])
    await copyFile("apps/desktop/src/" + folder + "/" + name, target + "/" + name);
}
