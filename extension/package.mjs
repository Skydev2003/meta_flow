import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const downloads = join(root, "downloads");
await mkdir(downloads, { recursive: true });

for (const browser of ["chrome", "firefox"]) {
  const cwd = join(root, "dist", browser);
  const { version, manifest_version } = JSON.parse(await readFile(join(cwd, "manifest.json"), "utf8"));
  if (manifest_version !== 3 || !/^\d+\.\d+\.\d+(\.\d+)?$/.test(version)) {
    throw new Error(`Could not package the ${browser} manifest`);
  }
  const edition = browser === "chrome" ? "chromium" : "firefox";
  const archive = join(downloads, `meta-flow-${version}-${edition}.zip`);
  const files = ["manifest.json", "panel.html", "panel.js", "panel.css", "content.js", "NotoSansThai.ttf", "NotoSansThai-OFL.txt",
    browser === "chrome" ? "chrome-background.js" : "background.js"];
  await rm(archive, { force: true });
  if (process.platform === "win32") {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Compress-Archive -LiteralPath ($env:META_FLOW_ZIP_FILES.Split(',')) -DestinationPath $env:META_FLOW_ZIP_OUTPUT -ErrorAction Stop"],
    { cwd, stdio: "inherit", env: { ...process.env, META_FLOW_ZIP_FILES: files.join(","), META_FLOW_ZIP_OUTPUT: archive } });
  } else {
    execFileSync("zip", ["-X", "-q", archive, ...files], { cwd, stdio: "inherit" });
  }
  console.log(archive);
}
