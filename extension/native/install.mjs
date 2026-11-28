import { execFileSync } from "node:child_process";
import { copyFile, chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") throw new Error("The native Meta Flow overlay requires macOS.");
const [extensionId, browser = "chrome"] = process.argv.slice(2);
if (!extensionId || !/^[a-p]{32}$/.test(extensionId) || !["chrome", "brave"].includes(browser)) {
  throw new Error("Usage: npm run install:overlay -- <Meta Flow extension ID> [chrome|brave]");
}

const buildDir = fileURLToPath(new URL("../../dist/native/", import.meta.url));
const compiled = join(buildDir, "meta-flow-status");
const library = join(homedir(), "Library", "Application Support");
const appDir = join(library, "Meta Flow");
const browserDir = browser === "brave" ? ["BraveSoftware", "Brave-Browser"] : ["Google", "Chrome"];
const manifestDir = join(library, ...browserDir, "NativeMessagingHosts");
const executable = join(appDir, "meta-flow-status");
const name = "com.meta_flow.status";

await mkdir(buildDir, { recursive: true });
execFileSync("swiftc", [
  "-O", "-parse-as-library", fileURLToPath(new URL("./StatusOverlay.swift", import.meta.url)), "-o", compiled,
], { stdio: "inherit" });
await mkdir(appDir, { recursive: true });
await mkdir(manifestDir, { recursive: true });
await copyFile(fileURLToPath(new URL("../../public/NotoSansThai.ttf", import.meta.url)), join(appDir, "NotoSansThai.ttf"));
await copyFile(fileURLToPath(new URL("../../public/NotoSansThai-OFL.txt", import.meta.url)), join(appDir, "NotoSansThai-OFL.txt"));
// Replace the executable atomically so macOS does not reuse the old binary's
// code-signing state and an open overlay can keep running until it closes.
const stagingDir = await mkdtemp(join(appDir, ".install-"));
try {
  const stagingBinary = join(stagingDir, "meta-flow-status");
  await copyFile(compiled, stagingBinary);
  await chmod(stagingBinary, 0o755);
  await rename(stagingBinary, executable);
} finally {
  await rm(stagingDir, { recursive: true, force: true });
}
await writeFile(join(manifestDir, `${name}.json`), JSON.stringify({
  name,
  description: "Meta Flow native status overlay",
  path: executable,
  type: "stdio",
  allowed_origins: [`chrome-extension://${extensionId}/`],
}, null, 2) + "\n");
console.log(`Meta Flow native status overlay registered for ${browser === "brave" ? "Brave" : "Chrome"}.`);
