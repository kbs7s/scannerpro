// Automatic folder backup. Headless Chromium cannot show the real folder picker, so the test hands the app an
// origin-private folder (same FileSystemDirectoryHandle API) and checks what gets written there.
import { chromium } from 'playwright';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } }); const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(process.env.APP || 'http://localhost:8080/'); await p.waitForFunction(() => window.__ssp);
const list = () => p.evaluate(async () => { const root = await navigator.storage.getDirectory(); const d = await root.getDirectoryHandle('backup-test', { create: true }); const out = {}; for await (const [n, h] of d.entries()) out[n] = (await h.getFile()).size; return out; });
await p.setInputFiles('#file-any', 'tests/fixtures/doc-photo.jpg');
await p.waitForFunction(() => window.__ssp.state.pages.length === 1, null, { timeout: 60000 });
await p.evaluate(async () => {
  const ab = await import('./js/autobackup.js');
  const root = await navigator.storage.getDirectory();
  await ab.useFolder(await root.getDirectoryHandle('backup-test', { create: true }));
  window.__ssp.settings.autoBackup = true;
});
let r = await p.evaluate(async () => (await import('./js/autobackup.js')).runBackup());
let files = await list();
ok(r.written === 1 && Object.keys(files).length === 1 && Object.values(files)[0] > 50000, 'first run writes the document as a .sspz file ' + JSON.stringify(files));
r = await p.evaluate(async () => (await import('./js/autobackup.js')).runBackup());
ok(r.written === 0, 'second run with no changes writes nothing');
// rename → new file name, old file removed; this goes through the automatic (debounced) path
await p.evaluate(async () => { const { saveDoc } = await import('./js/project.js'); await saveDoc({ title: 'Medical report' }); });
for (let i = 0; i < 40 && !Object.keys(await list()).some((n) => n.startsWith('Medical report')); i++) await p.waitForTimeout(1000);
files = await list();
ok(Object.keys(files).length === 1 && Object.keys(files)[0].startsWith('Medical report ('), 'after a save the backup updates by itself; renamed file replaces the old one ' + JSON.stringify(Object.keys(files)));
// the written file restores
const n = await p.evaluate(async () => {
  const root = await navigator.storage.getDirectory(); const d = await root.getDirectoryHandle('backup-test');
  let f; for await (const [, h] of d.entries()) f = await h.getFile();
  const { restoreBackup } = await import('./js/storage.js');
  return (await restoreBackup(f, { asCopy: true })).pages;
});
ok(n === 1, 'the backup file restores as a document with its page');
// settings UI
await p.evaluate(() => window.__ssp.goLibrary());
await p.click('#btn-settings'); await p.waitForTimeout(400);
await p.locator('.dlg[open] .tabs-inline button').nth(4).click(); await p.waitForTimeout(800);
const txt = await p.locator('.dlg[open]').innerText();
ok(/نسخ احتياطي تلقائي إلى مجلد/.test(txt) && /backup-test/.test(txt), 'Settings → Storage shows the folder section with the chosen folder');
await p.locator('.dlg[open] .group').first().screenshot({ path: 'tests/output/autobackup-settings.png' });
ok(!errs.length, 'no page errors ' + errs.join(' | '));
await b.close();
