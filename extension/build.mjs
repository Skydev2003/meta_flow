import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL(".", import.meta.url));
const versions = ["firefox", "chrome"];
const matches = ["https://www.meta.ai/*", "https://meta.ai/*"];
const common = {
  manifest_version: 3,
  name: "Meta Flow",
  version: "0.2.9",
  description: "จัดคิวภาพต้นทางและพรอมต์วิดีโอสำหรับ Meta AI",
  host_permissions: matches,
  content_scripts: [{ matches, js: ["content.js"], run_at: "document_idle" }],
  action: { default_title: "Meta Flow" },
};

const assets = await build({
  absWorkingDir: root,
  entryPoints: { panel: "src/index.tsx", content: "src/content.ts", "chrome-background": "src/background.ts" },
  outdir: "bundle",
  platform: "browser",
  external: ["/NotoSansThai.ttf"],
  bundle: true,
  minify: true,
  jsx: "automatic",
  target: ["chrome116", "firefox128"],
  write: false,
  logLevel: "warning",
});

for (const browser of versions) {
  const output = new URL(`../dist/${browser}/`, import.meta.url);
  await mkdir(output, { recursive: true });
  const options = browser === "firefox" ? {
    sidebar_action: { default_title: "Meta Flow", default_panel: "panel.html", open_at_install: false },
    background: { scripts: ["background.js"] },
    browser_specific_settings: { gecko: { id: "meta-flow@local", strict_min_version: "128.0", data_collection_permissions: { required: ["websiteContent"] } } },
  } : {
    minimum_chrome_version: "120",
    permissions: ["sidePanel", "storage", "alarms", "nativeMessaging", "debugger"],
    side_panel: { default_path: "panel.html" },
    background: { service_worker: "chrome-background.js" },
  };

  await Promise.all([
    ...assets.outputFiles.filter((file) => browser === "chrome" || !file.path.endsWith("chrome-background.js"))
      .map((file) => writeFile(new URL(file.path.split(/[\\/]/).pop(), output), file.contents)),
    copyFile(new URL("panel.html", import.meta.url), new URL("panel.html", output)),
    copyFile(new URL("../public/NotoSansThai.ttf", import.meta.url), new URL("NotoSansThai.ttf", output)),
    copyFile(new URL("../public/NotoSansThai-OFL.txt", import.meta.url), new URL("NotoSansThai-OFL.txt", output)),
    writeFile(new URL("manifest.json", output), JSON.stringify({ ...common, ...options }, null, 2)),
    ...(browser === "firefox" ? [writeFile(new URL("background.js", output), "browser.action.onClicked.addListener(() => browser.sidebarAction.toggle());\n")] : []),
  ]);
  console.log(`Built ${browser} extension`);
}
