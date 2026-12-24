// The window's icon where macOS looks for it. The window runs from
// node_modules/electron/dist/Electron.app, whose own icon is Electron's:
// app.dock.setIcon changes the Dock's tile and Cmd + Tab, which draws from
// it, but an app switcher that reads each running app's bundle icon
// (AltTab) still showed Electron's. So the bundle is given the desk's icon,
// drawn by launcher/icon.swift, as the .icns its Info.plist names.
//
// Only the icon file is replaced. Npm's Electron.app is linker-signed with
// no sealed resources, which `codesign --verify` already refuses as shipped
// ("code has no resources but signature indicates they must be present")
// and nothing at launch checks; a bundle that does not verify once changed
// is signed ad hoc, as the launcher is, and verifies. Its name stays Electron's: Spotlight indexes the bundle in
// node_modules, and named "Desk Surface" it would offer a bare Electron
// beside the launcher. `npm ci` brings Electron's icon back, and the next
// start of the window gives the desk's again (cli.mjs, launchWindow, before
// the window starts, from the state dir's icon; app/main.mjs, dockIcon,
// once it has drawn one).
//
// The launcher does not carry an Electron of its own instead: that is about
// 250 MB per version, and `npm ci` runs its postinstall in a node_modules
// with no launcher/ beside it.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { spawnSync, execFile } from 'node:child_process';

const ICON_SWIFT = path.join(path.dirname(path.dirname(new URL(import.meta.url).pathname)), 'launcher', 'icon.swift');

// The icon's files in the state dir, one pair per version of icon.swift:
// the PNG the Dock is given and the .icns the bundle is.
export function iconFiles(dir, script = ICON_SWIFT) {
  const tag = createHash('sha256').update(fs.readFileSync(script)).digest('hex').slice(0, 12);
  return { png: path.join(dir, 'icon', `dock-${tag}.png`), icns: path.join(dir, 'icon', `desk-${tag}.icns`) };
}

// The Electron.app an Electron binary runs from, when it is the one npm
// put in node_modules; null for any other, which is left alone.
export function electronApp(execPath) {
  const app = path.resolve(execPath, '..', '..', '..');
  return /\/node_modules\/electron\/dist\/Electron\.app$/.test(app) ? app : null;
}

// The bundle at `app` given `icns` as its icon, when it has another.
// Returns { changed, signed } or { error }. `run(cmd, args)` returns
// spawnSync's result.
export function brand(app, icns, run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' })) {
  try {
    const plist = path.join(app, 'Contents', 'Info.plist');
    const file = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIconFile', plist]).stdout?.trim() || 'electron.icns';
    const target = path.join(app, 'Contents', 'Resources', file.endsWith('.icns') ? file : `${file}.icns`);
    const want = fs.readFileSync(icns);
    if (fs.existsSync(target) && fs.readFileSync(target).equals(want)) return { changed: false };
    // Renamed into place, so an app reading it meanwhile reads one whole.
    const tmp = `${target}.desk-${process.pid}`;
    fs.writeFileSync(tmp, want);
    fs.renameSync(tmp, target);
    let signed = false;
    if (run('/usr/bin/codesign', ['--verify', app]).status !== 0) {
      signed = run('/usr/bin/codesign', ['--force', '--sign', '-', app]).status === 0;
    }
    // Finder, the Dock and Launch Services keep an icon by the bundle's
    // date: a new one shows once the bundle itself has changed.
    const now = new Date();
    fs.utimesSync(app, now, now);
    run('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', app]);
    return { changed: true, signed };
  } catch (e) {
    return { error: e.message };
  }
}

// The icon drawn into the state dir, PNG and .icns, by icon.swift and
// iconutil, unless there already. Calls back with (error) once done.
export function drawIcon(files, done, script = ICON_SWIFT) {
  if (fs.existsSync(files.png) && fs.existsSync(files.icns)) return done(null, false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-icon-'));
  const set = path.join(tmp, 'icon.iconset');
  execFile('swift', [script, set], { timeout: 120000 }, (err) => {
    try {
      if (err) throw err;
      const icns = path.join(tmp, 'icon.icns');
      const x = spawnSync('iconutil', ['-c', 'icns', set, '-o', icns], { encoding: 'utf8' });
      if (x.status !== 0) throw new Error(`iconutil: ${(x.stderr || '').trim() || `exit ${x.status}`}`);
      fs.mkdirSync(path.dirname(files.png), { recursive: true, mode: 0o700 });
      fs.copyFileSync(path.join(set, 'icon_512x512@2x.png'), files.png);
      fs.copyFileSync(icns, files.icns);
      done(null, true);
    } catch (e) {
      done(e);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}
