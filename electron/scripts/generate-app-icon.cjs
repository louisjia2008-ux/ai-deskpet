/* global __dirname, process, Buffer, console */
/* Regenerate the app icons with: npx electron scripts/generate-app-icon.cjs
   Source: resources/icon/deskpet-source.png (1024 px, the squircle on the 824 px macOS grid). Writes deskpet.icns (macOS, via iconutil),
   deskpet.ico (Windows, PNG entries) and deskpet.png (1024, Linux and the dock in development). */
const { app, BrowserWindow, nativeImage } = require('electron');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const folder = path.resolve(__dirname, '../resources/icon');
const source = readFileSync(path.join(folder, 'deskpet-source.png'));

const ico = (images) => {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, entry); header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8); header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(image => image.png)]);
};

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const work = mkdtempSync(path.join(tmpdir(), 'deskpet-icon-'));
  try {
    await window.loadURL('data:text/html,<meta charset="utf-8">');
    const render = async (size) => {
      const data = await window.webContents.executeJavaScript(`(async () => {
        const image = new Image();
        image.src = ${JSON.stringify(`data:image/png;base64,${source.toString('base64')}`)};
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = ${size}; canvas.height = ${size};
        const context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, ${size}, ${size});
        return canvas.toDataURL('image/png');
      })()`);
      const decoded = nativeImage.createFromDataURL(data);
      if (decoded.isEmpty() || decoded.getSize().width !== size) throw new Error(`Generated ${size}px icon failed native decoding`);
      return Buffer.from(data.split(',')[1], 'base64');
    };
    const iconset = path.join(work, 'deskpet.iconset');
    execFileSync('mkdir', ['-p', iconset]);
    for (const base of [16, 32, 128, 256, 512]) {
      writeFileSync(path.join(iconset, `icon_${base}x${base}.png`), await render(base));
      writeFileSync(path.join(iconset, `icon_${base}x${base}@2x.png`), await render(base * 2));
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(folder, 'deskpet.icns')]);
    writeFileSync(path.join(folder, 'deskpet.ico'), ico(await Promise.all([16, 24, 32, 48, 64, 128, 256].map(async size => ({ size, png: await render(size) })))));
    writeFileSync(path.join(folder, 'deskpet.png'), await render(1024));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
    window.destroy();
    app.quit();
  }
});
