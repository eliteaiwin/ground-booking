import { test, expect, type Browser, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';

const API = process.env.API || 'http://localhost:8000';
const LOGIN = { identifier: process.env.E2E_USER || '9900000001', password: process.env.E2E_PASS || 'password123' };
const GAME = process.env.GAME || '1';
const OUT = process.env.OUT || 'e2e-results';
const SCREENS: Record<string, string> = { home: '/', game: `/game/${GAME}`, 'create-game': '/create-game', login: '/', manage: '/manage' };
const SIZES = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];
const THEMES = ['light', 'dark'] as const;

let token = '';
test.beforeAll(async ({ request }) => {
  token = process.env.TOKEN || (await (await request.post(`${API}/api/auth/login`, { data: LOGIN })).json()).token;
  fs.mkdirSync(OUT, { recursive: true });
});

async function open(browser: Browser, theme: string, size: { width: number; height: number }, signedIn: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: size, colorScheme: theme === 'dark' ? 'light' : 'dark' });
  await ctx.addInitScript(([t, tok, auth]) => {
    localStorage.setItem('theme', t);
    localStorage.setItem('getapp_dismissed', '1');
    if (auth) localStorage.setItem('token', tok);
  }, [theme, token, signedIn] as const);
  const page = await ctx.newPage();
  if (signedIn) {
    // The account's saved theme wins over this device's, so make it match the theme under test.
    await ctx.request.put(`${API}/api/auth/me/theme`, { data: { theme }, headers: { Authorization: `Bearer ${token}` } });
    await page.goto('/me');
    await page.getByTestId('me-switch-role').click({ timeout: 5000 }).catch(() => {});
    await page.getByRole('button', { name: 'Admin', exact: true }).click({ timeout: 3000 }).catch(() => {});
    await page.waitForLoadState('networkidle');
  }
  return page;
}

for (const theme of THEMES) for (const size of SIZES) for (const [name, path] of Object.entries(SCREENS)) {
  test(`${name} ${theme} ${size.width}`, async ({ browser }) => {
    const page = await open(browser, theme, size, name !== 'login');
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(800);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    await expect(page.locator('#root > *').first()).toBeVisible();
    // The OS preference is the opposite theme, so a forced choice must win over it.
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${OUT}/${name}-${theme}-${size.width}.png`, fullPage: true });
    const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    const issues = axe.violations.flatMap(v => v.nodes.map(n => `${n.target.join(' ')} :: ${n.failureSummary?.split('\n').slice(1).join(' ')}`));
    fs.writeFileSync(`${OUT}/axe-${name}-${theme}-${size.width}.json`, JSON.stringify(issues, null, 1));
    expect(issues, issues.slice(0, 15).join('\n')).toEqual([]);
    await page.context().close();
  });
}

test('switching theme in Profile changes the whole app at once, without reload', async ({ browser }) => {
  const page = await open(browser, 'light', SIZES[0], true);
  await page.goto('/me');
  await page.evaluate(() => { (window as unknown as { marker: number }).marker = 1; });
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const before = await bg();
  await page.getByTestId('color-mode-dark').first().click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  expect(await bg()).not.toBe(before);
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(1);
  await page.context().close();
});

test('dark reload paints dark before the app loads (no white flash)', async ({ browser }) => {
  const page = await open(browser, 'dark', SIZES[0], false);
  await page.route('**/src/main.tsx*', r => new Promise(res => setTimeout(() => res(r.continue()), 1500)));
  await page.route('**/assets/*.js', r => new Promise(res => setTimeout(() => res(r.continue()), 1500)));
  await page.goto('/', { waitUntil: 'commit' });
  await page.waitForFunction(() => document.body !== null);
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
  await page.context().close();
});
