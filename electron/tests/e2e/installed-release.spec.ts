import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

async function installedExecutable(requested: string): Promise<string> {
  expect(isAbsolute(requested), 'DESKPET_INSTALLED_EXE must name the absolute path to the installed application executable.').toBe(true);
  const executable = await realpath(requested);
  expect((await stat(executable)).isFile()).toBe(true);
  if (process.platform === 'linux') {
    const owner = execFileSync('dpkg-query', ['-S', executable], { encoding: 'utf8' }).trim();
    expect(owner, 'The installed deskpet-electron Debian package must own this executable.').toBe(`deskpet-electron: ${executable}`);
  } else if (process.platform === 'win32') {
    expect(basename(executable).toLowerCase()).toBe('deskpet-electron.exe');
    expect(basename(dirname(executable)), 'Pass the application inside the installed Squirrel version directory.').toMatch(/^app-\d/i);
    expect((await stat(join(dirname(dirname(executable)), 'Update.exe'))).isFile()).toBe(true);
  }
  return executable;
}

async function openInstalled(executable: string, profile: string, isolatedRoot?: string): Promise<ElectronApplication> {
  // An explicit executablePath skips Playwright's development Electron loader.
  // Inherit the OS login session (DPAPI or Secret Service/KWallet) and display.
  const application = await electron.launch({
    executablePath: executable, args: isolatedRoot ? [`--deskpet-isolated-profile=${isolatedRoot}`] : [],
    chromiumSandbox: true, timeout: 45_000,
  });
  try {
    const identity = await application.evaluate(async ({ app, safeStorage }) => {
      await app.whenReady();
      return {
        packaged: app.isPackaged, executable: app.getPath('exe'), userData: app.getPath('userData'),
        appPath: app.getAppPath(), name: app.getName(), appData: app.getPath('appData'),
        deskpetArgs: process.argv.filter(arg => arg.startsWith('--deskpet-')),
        mockKeychain: app.commandLine.hasSwitch('use-mock-keychain'),
        available: safeStorage.isEncryptionAvailable(),
        backend: process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform,
      };
    });
    expect(identity.packaged, 'The launched process must be the packaged application.').toBe(true);
    expect(await realpath(identity.executable)).toBe(executable);
    expect(basename(identity.appPath)).toBe('app.asar');
    expect(await realpath(identity.userData)).toBe(await realpath(profile));
    if (isolatedRoot) {
      expect(identity.name).toBe('DeskPet Electron Candidate');
      expect(identity.deskpetArgs).toEqual([`--deskpet-isolated-profile=${isolatedRoot}`]);
    } else {
      expect(identity.name).toBe('DeskPet Electron');
      expect(identity.deskpetArgs).toEqual([]);
      expect(await realpath(identity.appData)).toBe(await realpath(dirname(profile)));
    }
    expect(identity.mockKeychain, 'The release check must use the OS credential store.').toBe(false);
    expect(identity.available, `Electron secure storage is unavailable (backend ${identity.backend}).`).toBe(true);
    if (process.platform === 'linux') {
      expect(identity.backend, 'Start an unlocked Secret Service or KWallet in the same login/DBus session.').toMatch(/^(gnome_libsecret|kwallet(?:5|6)?)$/);
    }
    expect(await application.evaluate(({ safeStorage }) => {
      const sample = 'DeskPet release verification';
      const sealed = safeStorage.encryptString(sample);
      return !sealed.equals(Buffer.from(sample)) && safeStorage.decryptString(sealed) === sample;
    }), 'The actual OS credential store must encrypt and decrypt a disposable value.').toBe(true);
    await test.info().attach(`launch-${isolatedRoot ? 'isolated' : 'normal'}`, {
      body: JSON.stringify(identity, null, 2), contentType: 'application/json',
    });
    await expect.poll(() => application.windows().map(page => page.url()), {
      message: 'The installed application must open both DeskPet renderer windows.', timeout: 30_000,
    }).toEqual(expect.arrayContaining([
      expect.stringMatching(/^deskpet:\/\/app\/main_window\//),
      expect.stringMatching(/^deskpet:\/\/app\/overlay_window\//),
    ]));
    return application;
  } catch (error) {
    await application.close();
    throw error;
  }
}

test('installed release opens both windows and preserves an appearance change after restart', async () => {
  const info = test.info();
  const requested = process.env.DESKPET_INSTALLED_EXE;
  test.skip(requested === undefined, 'Set DESKPET_INSTALLED_EXE to run installed-release acceptance.');
  test.setTimeout(150_000);
  const executable = await installedExecutable(requested!);
  // The installer workflow owns a new VM. Only that disposable Windows/Linux
  // desktop may exercise the default profile. Every local run uses isolation.
  const hosted = process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted'
    && (process.platform === 'win32' || process.platform === 'linux');
  const root = hosted ? undefined : await realpath(await mkdtemp(join(tmpdir(), 'deskpet-installed-')));
  let application: ElectronApplication | undefined;
  try {
    let profile: string;
    if (root) {
      await writeFile(join(root, 'isolated-candidate.json'), JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate' }), { flag: 'wx', mode: 0o600 });
      profile = join(root, 'profile');
    } else {
      const appData = process.platform === 'win32' ? process.env.APPDATA : process.env.XDG_CONFIG_HOME;
      if (!appData || !isAbsolute(appData)) throw new Error('The hosted installer session must provide an absolute APPDATA or disposable XDG_CONFIG_HOME.');
      profile = join(appData, 'DeskPet Electron');
    }
    for (const phase of ['first-launch', 'restarted'] as const) {
      application = await openInstalled(executable, profile, root);
      const consolePage = application.windows().find(page => page.url().startsWith('deskpet://app/main_window/'))!;
      const overlay = application.windows().find(page => page.url().startsWith('deskpet://app/overlay_window/'))!;
      const shell = consolePage.locator('.app-shell');
      await expect(shell).toBeVisible();
      await expect(overlay.locator('.setup-card')).toBeVisible();
      expect(await shell.evaluate(element => window.getComputedStyle(element).getPropertyValue('--sky-100').trim()), 'The Sky Glass stylesheet must be active.').not.toBe('');
      await consolePage.locator('nav').getByRole('button', { name: /^(Settings|设置)$/ }).click();
      const theme = consolePage.locator('#theme');
      if (phase === 'first-launch') {
        await expect(theme, 'The disposable profile must start with its default theme.').toHaveValue('system');
        await theme.selectOption('dark');
      }
      await expect(theme).toHaveValue('dark');
      await expect(shell).toHaveAttribute('data-theme', 'dark');
      await expect(overlay.locator('.overlay-root')).toHaveAttribute('data-theme', 'dark');
      for (const [name, page] of [['console', consolePage], ['overlay', overlay]] as const) {
        const path = info.outputPath(`${phase}-${name}.png`);
        await page.screenshot({ path, scale: 'css' });
        await info.attach(`${phase}-${name}`, { path, contentType: 'image/png' });
      }
      await application.close();
      application = undefined;
    }
    const settings = JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'));
    expect(settings.data.theme).toBe('dark');
    expect(settings.data.autoLaunch).toBe(false);
  } finally {
    await application?.close();
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
