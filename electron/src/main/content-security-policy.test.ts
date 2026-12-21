import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from './content-security-policy';

describe('Live2D content security policy', () => {
  it('allows only the validated Core and model assets in the overlay document', () => {
    const policy = contentSecurityPolicy('deskpet://app/overlay_window/index.html');
    const directives = Object.fromEntries(policy.split(';').map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }));
    expect(directives['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'", 'deskpet://managed/core/live2dcubismcore.min.js']);
    expect(directives['connect-src']).toEqual(["'self'", 'deskpet://managed/models/']);
    expect(directives['img-src']).toContain('deskpet://managed/models/');
    expect(directives['script-src']).not.toContain("'unsafe-eval'");
    expect(directives['script-src']).not.toContain('deskpet://managed/models/');
    expect(policy).not.toMatch(/https?:|\*/);
  });

  it('does not grant Live2D permissions to the console, managed content or other origins', () => {
    for (const source of ['deskpet://managed/models/model/a.model3.json', 'https://app/overlay_window/index.html']) {
      const policy = contentSecurityPolicy(source);
      expect(policy).toContain("script-src 'self';");
      expect(policy).not.toContain('deskpet://managed');
      expect(policy).not.toContain('wasm-unsafe-eval');
    }
  });

  it('allows managed reply images in the console without granting model, script or network access', () => {
    const policy = contentSecurityPolicy('deskpet://app/main_window/index.html');
    expect(policy).toContain("img-src 'self' data: deskpet://managed/reply-images/;");
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("connect-src 'self';");
    expect(policy).not.toContain('deskpet://managed/models/');
    expect(policy).toContain('frame-src http://127.0.0.1:38271');
    expect(policy.replace('http://127.0.0.1:38271', '')).not.toMatch(/https?:|\*|wasm-unsafe-eval/u);
    expect(contentSecurityPolicy('deskpet://app/overlay_window/index.html')).toContain("frame-src 'none'");
  });
});

it('limits development map embedding to the compiled console entry and blob images to squaremap', () => {
  const entry = 'http://127.0.0.1:54567/main_window/index.html';
  expect(contentSecurityPolicy(entry, entry)).toContain('frame-src http://127.0.0.1:38271');
  expect(contentSecurityPolicy(entry)).toContain("frame-src 'none'");
  for (const source of [entry.replace('54567', '54568'), entry.replace('main_window', 'overlay_window'), entry + '?x',
    entry.replace('127.0.0.1', 'localhost'), 'http://127.0.0.1:38271/', 'deskpet://app/overlay_window/index.html']) {
    expect(contentSecurityPolicy(source, entry)).toContain("frame-src 'none'");
  }
  expect(contentSecurityPolicy('http://127.0.0.1:38271/?world=minecraft_overworld')).toContain("img-src 'self' data: blob:;");
  for (const source of [entry, 'http://127.0.0.1:38272/', 'deskpet://app/main_window/index.html', 'http://localhost:38271/']) {
    expect(contentSecurityPolicy(source, entry)).not.toContain('blob:');
  }
});
