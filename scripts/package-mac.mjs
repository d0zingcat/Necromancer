import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { appIcon } from "./mac-icon.mjs";

if (process.platform !== "darwin") throw new Error("The macOS package must be built on a Mac.");

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const bundleId = "dev.necromancer.workbench";
const electronPackage = JSON.parse(readFileSync("node_modules/electron/package.json", "utf8"));
const electronApp = resolve(process.env.NECROMANCER_ELECTRON_APP || "node_modules/electron/dist/Electron.app");
const plistBuddy = "/usr/libexec/PlistBuddy";
const output = resolve("release");

function call(command, args) {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

function setPlist(plist, key, value) {
  const result = spawnSync(plistBuddy, ["-c", `Set :${key} ${value}`, plist], { stdio: "ignore" });
  if (result.status !== 0) call(plistBuddy, ["-c", `Add :${key} string ${value}`, plist]);
}

function renameHelper(directory, name) {
  const original = join(directory, name);
  const plist = join(original, "Contents", "Info.plist");
  if (!existsSync(plist)) return;
  const executable = basename(name, ".app");
  const replacement = executable.replace(/^Electron/, manifest.productName);
  const variant = executable.match(/\(([^)]+)\)/)?.[1].toLowerCase();
  const identifier = executable.includes("Login") ? `${bundleId}.loginhelper`
    : `${bundleId}.helper${variant ? `.${variant}` : ""}`;
  for (const key of ["CFBundleExecutable", "CFBundleName", "CFBundleDisplayName"]) {
    setPlist(plist, key, replacement);
  }
  setPlist(plist, "CFBundleIdentifier", identifier);
  const bin = join(original, "Contents", "MacOS");
  renameSync(join(bin, executable), join(bin, replacement));
  renameSync(original, join(directory, name.replace(/^Electron/, manifest.productName)));
}

if (!existsSync(electronApp)) throw new Error("Electron.app was not found. Run npm ci to install the matching runtime.");
const runtimeVersion = call(plistBuddy, ["-c", "Print :CFBundleShortVersionString", join(electronApp, "Contents", "Info.plist")]);
if (runtimeVersion !== electronPackage.version) throw new Error(`Expected Electron ${electronPackage.version}, got ${runtimeVersion}.`);

mkdirSync(output, { recursive: true });
const stage = mkdtempSync(join(output, ".package-"));
const appName = `${manifest.productName}.app`;
const artifactName = `${manifest.productName}-${manifest.version}-mac-${process.arch}`;
try {
  const bundle = join(stage, appName);
  call("ditto", [electronApp, bundle]);

  const contents = join(bundle, "Contents");
  const plist = join(contents, "Info.plist");
  const resources = join(contents, "Resources");
  const electronExecutable = call(plistBuddy, ["-c", "Print :CFBundleExecutable", plist]);
  for (const directory of [join(contents, "Frameworks"), join(contents, "Library", "LoginItems")]) {
    if (!existsSync(directory)) continue;
    for (const name of readdirSync(directory)) {
      if (name.startsWith("Electron ") && name.endsWith(".app")) renameHelper(directory, name);
    }
  }
  const values = {
    CFBundleExecutable: manifest.productName,
    CFBundleDisplayName: manifest.productName,
    CFBundleName: manifest.productName,
    CFBundleIdentifier: bundleId,
    CFBundleIconFile: "Necromancer.icns",
    CFBundleShortVersionString: manifest.version,
    CFBundleVersion: manifest.version,
  };
  for (const [key, value] of Object.entries(values)) setPlist(plist, key, value);
  const bin = join(contents, "MacOS");
  renameSync(join(bin, electronExecutable), join(bin, manifest.productName));
  writeFileSync(join(resources, "Necromancer.icns"), appIcon());

  rmSync(join(resources, "default_app.asar"), { force: true });
  const appDirectory = join(resources, "app");
  mkdirSync(appDirectory);
  cpSync("dist", join(appDirectory, "dist"), { recursive: true });
  writeFileSync(join(appDirectory, "package.json"), JSON.stringify({
    name: manifest.name, productName: manifest.productName, version: manifest.version,
    description: manifest.description, main: manifest.main, type: manifest.type,
  }));
  for (const license of ["LICENSE", "LICENSES.chromium.html"]) {
    const upstream = join(dirname(electronApp), license);
    if (existsSync(upstream)) cpSync(upstream, join(resources, `Electron-${basename(license)}`));
  }

  call("codesign", ["--force", "--deep", "--sign", "-", "--timestamp=none", bundle]);
  call("codesign", ["--verify", "--deep", "--strict", bundle]);
  const archive = join(stage, `${artifactName}.zip`);
  call("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", bundle, archive]);
  rmSync(join(output, appName), { recursive: true, force: true });
  renameSync(bundle, join(output, appName));
  const zip = join(output, basename(archive));
  renameSync(archive, zip);
  console.log(zip);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
