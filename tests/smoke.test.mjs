import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  esc,
  isValidEmail,
  safeDate,
  safeId,
  safeTime,
  safeUrl,
  toGenericAuthError,
  validatePassword,
  validatePlannerData,
} from '../src/lib/security.js';
import {
  buildStateFromSupabaseRows,
  buildSupabaseRecordsFromState,
  createDefaultPlannerState,
  deduplicateRecords,
  hasMeaningfulPlannerData,
  resolveLastWriteWins,
} from '../src/lib/migration.js';

test('XSS escaping neutralizes HTML, attributes, and script payloads', () => {
  const payload = `</textarea><script>alert("xss")</script>'&`;
  const escaped = esc(payload);
  assert.ok(!escaped.includes('<script>'));
  assert.ok(!escaped.includes('</textarea>'));
  assert.ok(!escaped.includes('"'));
  assert.ok(!escaped.includes("'"));
  assert.equal(escaped, '&lt;/textarea&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&#39;&amp;');
});

test('Input validators enforce safe IDs, dates, times, URLs, emails, and passwords', () => {
  assert.equal(safeId('abc_123-xyz'), 'abc_123-xyz');
  assert.equal(safeId("abc';alert(1)//"), '');
  assert.equal(safeDate('2026-02-28'), true);
  assert.equal(safeDate('2026-02-31'), false);
  assert.equal(safeTime('09:30'), true);
  assert.equal(safeTime('25:99'), false);
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('https://example.com'), 'https://example.com/');
  assert.equal(isValidEmail('user@example.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.notEqual(validatePassword('short'), '');
  assert.equal(validatePassword('StrongPass123'), '');
});

test('Generic auth errors prevent account enumeration', () => {
  assert.equal(
    toGenericAuthError({ message: 'User not found' }, 'login'),
    'Invalid email or password.'
  );
  assert.equal(
    toGenericAuthError({ message: 'User already registered' }, 'signup'),
    'If this email can be registered, a verification message has been sent.'
  );
  assert.equal(
    toGenericAuthError({ status: 429, message: 'Too many requests' }, 'login'),
    'Too many attempts. Please wait a minute and try again.'
  );
});

test('Planner data validation rejects malformed or unsafe backups', () => {
  const valid = createDefaultPlannerState();
  assert.equal(validatePlannerData(valid), true);

  const badId = createDefaultPlannerState();
  badId.items.push({
    id: 'bad"onclick=alert(1)',
    kind: 'Tasks',
    name: 'Test',
    date: '2026-01-01',
    time: '',
    note: '',
    tag: '',
    unit: '',
    target: 100,
    value: 0,
    rate: 20,
  });
  assert.equal(validatePlannerData(badId), false);
});

test('Migration mapping is deterministic and idempotent when run twice', () => {
  const sample = createDefaultPlannerState();
  sample.name = 'Asha';
  sample.days['2026-01-10'] = {
    done: { h1: true },
    water: 6,
    sleep: 7.5,
    note: 'A calm morning <img src=x onerror=alert(1)>',
    memory: 'Tea on the balcony',
    grateful: 'Sunshine',
    mood: 4,
    care: ['sc1'],
  };
  sample.items.push(
    { id: 't1', kind: 'Tasks', name: 'Read docs', date: '2026-01-10', time: '09:00', checked: true, note: '', tag: 'Work', unit: '', target: 100, value: 0, rate: 20 },
    { id: 'g1', kind: 'Goals', name: 'Run 5k', date: '2026-01-01', time: '', checked: false, note: '', tag: '', unit: 'km', target: 5, value: 2, rate: 20 },
    { id: 'd1', kind: 'Dreams', name: 'Visit Kyoto', date: '2026-01-01', time: '', checked: false, note: '', tag: '', unit: '', target: 100, value: 0, rate: 20 },
    { id: 'b1', kind: 'Library', name: 'Clean Code', date: '2026-01-02', time: '', checked: false, note: 'Notes', tag: 'Author', unit: '', target: 400, value: 120, rate: 20 },
    { id: 'sc1', kind: 'Self care', name: 'Stretch', date: '2026-01-10', time: '', checked: false, note: '', tag: '', unit: '', target: 100, value: 0, rate: 20 }
  );
  sample.reviews['2026-01-05'] = { Wins: 'Stayed consistent', Lessons: 'Sleep early', 'Next week': 'Walk daily' };

  assert.equal(hasMeaningfulPlannerData(sample), true);

  const run1 = buildSupabaseRecordsFromState(sample, '2026-01-10T10:00:00.000Z');
  const run2 = buildSupabaseRecordsFromState(sample, '2026-01-10T10:00:00.000Z');

  // Re-running migration and upserting by natural keys produces ZERO duplicates
  const combinedTasks = deduplicateRecords([...run1.tasks, ...run2.tasks], (x) => x.client_id);
  const combinedHabits = deduplicateRecords([...run1.habits, ...run2.habits], (x) => x.client_id);
  const combinedLogs = deduplicateRecords([...run1.habitLogs, ...run2.habitLogs], (x) => `${x.habit_client_id}:${x.log_date}`);
  const combinedWater = deduplicateRecords([...run1.waterLogs, ...run2.waterLogs], (x) => x.log_date);

  assert.equal(combinedTasks.length, 1);
  assert.equal(combinedHabits.length, sample.habits.length);
  assert.equal(combinedLogs.length, 1);
  assert.equal(combinedWater.length, 1);

  // Round-trip reconstruction preserves data faithfully
  const restored = buildStateFromSupabaseRows({
    profile: { display_name: run1.profile.display_name },
    settings: run1.settings,
    habits: run1.habits,
    habitLogs: run1.habitLogs,
    dailyEntries: run1.dailyEntries,
    waterLogs: run1.waterLogs,
    sleepLogs: run1.sleepLogs,
    tasks: run1.tasks,
    goals: run1.goals,
    dreams: run1.dreams,
    journalEntries: run1.journalEntries,
    libraryBooks: run1.libraryBooks,
    selfCareLogs: run1.selfCareLogs,
    plannerItems: run1.plannerItems,
    weeklyReviews: run1.weeklyReviews,
  });

  assert.equal(restored.name, 'Asha');
  assert.equal(restored.days['2026-01-10'].water, 6);
  assert.equal(restored.days['2026-01-10'].sleep, 7.5);
  assert.equal(restored.items.length, 5);
  assert.equal(restored.reviews['2026-01-05'].Wins, 'Stayed consistent');
});

test('Last-write-wins conflict strategy chooses newest timestamp and flags conflicts', () => {
  const local = { name: 'Local edit', updated_at: '2026-01-10T12:00:00Z' };
  const remoteOlder = { name: 'Remote older', updated_at: '2026-01-10T11:00:00Z' };
  const res1 = resolveLastWriteWins(local, remoteOlder);
  assert.equal(res1.winner, 'local');
  assert.ok(res1.conflict !== null);

  const remoteNewer = { name: 'Remote newer', updated_at: '2026-01-10T13:00:00Z' };
  const res2 = resolveLastWriteWins(local, remoteNewer);
  assert.equal(res2.winner, 'remote');
  assert.ok(res2.conflict !== null);
});

test('No service_role or sb_secret_ keys exist in frontend source files', () => {
  const root = process.cwd();
  const scanTargets = ['src', 'public', 'index.html', 'vite.config.js', 'server.js', '.env.example'];
  const findings = [];

  function scanPath(target) {
    const full = path.join(root, target);
    if (!fs.existsSync(full)) return;
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(full)) {
        scanPath(path.join(target, entry));
      }
      return;
    }
    const content = fs.readFileSync(full, 'utf8');
    // Match actual key assignments/values, ignoring comments warning against them
    if (/eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{20,}/.test(content)) {
      findings.push(`${target}: JWT-like literal found`);
    }
    if (/sb_secret_[A-Za-z0-9_-]{10,}/.test(content)) {
      findings.push(`${target}: sb_secret_ literal found`);
    }
    if (/SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"]?[^\s'"]+/.test(content)) {
      findings.push(`${target}: hardcoded SUPABASE_SERVICE_ROLE_KEY value found`);
    }
  }

  for (const t of scanTargets) scanPath(t);
  assert.deepEqual(findings, []);
});

test('PWA manifest exists, is valid JSON, and configures Daynoura with local icons', () => {
  const manifestPath = path.join(process.cwd(), 'public', 'manifest.webmanifest');
  assert.equal(fs.existsSync(manifestPath), true);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.name, 'Daynoura');
  assert.equal(manifest.short_name, 'Daynoura');
  assert.ok(manifest.short_name.length <= 12);
  assert.equal(manifest.description, 'Light for your daily rhythm');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.id, '/');
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.display_override, ['window-controls-overlay', 'standalone']);
  assert.equal(manifest.orientation, 'portrait-primary');
  assert.equal(manifest.lang, 'en');
  assert.ok(manifest.theme_color);
  assert.ok(manifest.background_color);

  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  const sizes = new Set(manifest.icons.map((i) => i.sizes));
  assert.equal(sizes.has('192x192'), true);
  assert.equal(sizes.has('512x512'), true);

  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith('/'), `Icon must be local same-origin path: ${icon.src}`);
    assert.ok(!/^https?:\/\//i.test(icon.src), `External icon URL not allowed: ${icon.src}`);
    assert.notEqual(icon.purpose, 'any maskable');
    const filePath = path.join(process.cwd(), 'public', icon.src.replace(/^\//, ''));
    assert.equal(fs.existsSync(filePath), true, `Missing icon file: ${filePath}`);
  }
});

test('Daynoura brand icons exist and are valid PNG files', () => {
  for (const rel of ['public/icons/daynoura-192.png', 'public/icons/daynoura-512.png', 'public/apple-touch-icon.png']) {
    const full = path.join(process.cwd(), rel);
    assert.equal(fs.existsSync(full), true, `Missing ${rel}`);
    const header = fs.readFileSync(full).subarray(0, 8);
    assert.deepEqual([...header], [137, 80, 78, 71, 13, 10, 26, 10], `Invalid PNG signature: ${rel}`);
  }
});

test('index.html references manifest, theme-color, apple-touch-icon, and preserves SEO metadata', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.match(html, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest"/i);
  assert.match(html, /<meta\s+name="theme-color"\s+content="#/i);
  assert.match(html, /<link\s+rel="apple-touch-icon"[^>]+href="\/apple-touch-icon\.png"/i);
  assert.match(html, /<link\s+rel="canonical"\s+href="https:\/\/daynoura\.vercel\.app\/"/i);
});

test('Service worker exists, caches static shell only, and is registered once after window load', () => {
  const swPath = path.join(process.cwd(), 'public', 'sw.js');
  assert.equal(fs.existsSync(swPath), true);
  const sw = fs.readFileSync(swPath, 'utf8');
  assert.match(sw, /\/manifest\.webmanifest/);
  assert.match(sw, /\/icons\/daynoura-192\.png/);
  assert.match(sw, /\/icons\/daynoura-512\.png/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);

  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.match(html, /window\.addEventListener\("load"/);
  assert.match(html, /navigator\.serviceWorker\.register\("\/sw\.js",\s*\{\s*scope:\s*"\/"\s*\}\)/);
  assert.match(html, /location\.protocol === "https:" \|\| location\.hostname === "localhost"/);

  const mainJs = fs.readFileSync(path.join(process.cwd(), 'src', 'main.js'), 'utf8');
  const htmlRegs = html.match(/navigator\.serviceWorker\.register\(/g) || [];
  const mainRegs = mainJs.match(/navigator\.serviceWorker\.register\(/g) || [];
  assert.equal(htmlRegs.length + mainRegs.length, 1, 'Expected exactly one service worker registration');
});

test('Digital Asset Links uses template only and does not ship invalid placeholder assetlinks.json', () => {
  const templatePath = path.join(process.cwd(), 'public', '.well-known', 'assetlinks.template.json');
  assert.equal(fs.existsSync(templatePath), true);
  const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
  assert.equal(template[0]?.target?.package_name, 'app.daynoura.planner');

  const prodAssetLinksPath = path.join(process.cwd(), 'public', '.well-known', 'assetlinks.json');
  assert.equal(fs.existsSync(prodAssetLinksPath), false);
});

