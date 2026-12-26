import './styles/glow.css';
import {
  navIcon,
  SCENE_META,
  scenePreviewSvg,
  moodFaceSvg,
  orchardTreeSvg,
  bookCoverPalette,
  bookCoverArtSvg,
  openBookMiniSvg,
  shelfPlantSvg,
  shelfFrameSvg,
  shelfCatSvg,
} from './lib/visuals.js';
import {
  esc,
  safeDate,
  safeId,
  sanitizeItemKind,
  validatePlannerData,
  validatePassword,
  clearSensitiveUrlState,
} from './lib/security.js';
import { isSupabaseConfigured, supabaseConfigError } from './lib/supabase.js';
import {
  getMeta,
  loadLocalState,
  saveLocalState,
  setMeta,
} from './lib/idb.js';
import {
  LEGACY_STORAGE_KEY,
  createDefaultPlannerState,
  emptyDay,
  hasMeaningfulPlannerData,
  readLegacyLocalData,
} from './lib/migration.js';
import {
  deleteRemoteItemByClientId,
  deleteRemoteSelfCareLog,
  enqueueSnapshotSync,
  flushSyncQueue,
  getSyncState,
  isOnline,
  listConflicts,
  onSyncStatus,
  pullFullStateFromSupabase,
  pushFullStateToSupabase,
  refreshPendingCount,
} from './lib/sync.js';
import {
  deleteAccountAndData,
  exportAccountData,
  fetchOwnProfile,
  getAuthCapabilities,
  getCurrentSession,
  reauthenticateWithPassword,
  requestPasswordReset,
  resendVerificationEmail,
  signInWithEmail,
  signOutAccount,
  signUpWithEmail,
  subscribeAuthChanges,
  updateOwnProfile,
  updatePassword,
} from './lib/auth.js';

// ============================================================================
// Core helpers & constants (preserved from original Glow Planner)
// ============================================================================
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const dt = (k) => new Date(`${k}T12:00:00`);
const add = (k, n) => {
  const d = dt(k);
  d.setDate(d.getDate() + n);
  return iso(d);
};
const seq = (n) => Array.from({ length: n }, (_, i) => i);
const fmt = (k, opt = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  dt(k).toLocaleDateString('en-GB', opt);
const week = (k) => seq(7).map((i) => add(k, i - ((dt(k).getDay() + 6) % 7)));
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const scenes = ['Christmas village', 'Night sky', 'Meadow', 'Coral reef', 'Koi pond'];
const colors = ['#89cafa', '#ffb084', '#b9a3ff', '#ffb5c1', '#8ed5b4', '#f9d585', '#a4b7ff', '#d8acdd'];
const icons = ['◉', '✦', '✿', '◍', '❀'];
const themes = [
  'Midnight Bloom',
  'Sage Garden',
  'Lavender Dreams',
  'Vanilla Latte',
  'Peach Blossom',
  'Midnight Gold',
  'Matcha Morning',
  'Ocean Mist',
  'Rose Tea',
  'Cocoa',
  'Frost',
  'Twilight',
];
const acc = [
  '#edadd4',
  '#608466',
  '#8e6fc1',
  '#a37048',
  '#bc6257',
  '#edc57b',
  '#738344',
  '#4088ab',
  '#bd608a',
  '#b78162',
  '#6292be',
  '#beafff',
];
const hues = [304, 136, 261, 34, 10, 225, 80, 202, 334, 25, 213, 244];

const groups = {
  Planner: ['Today', 'Index', 'Year', 'Month', 'Week', 'Daily plan', 'Important dates'],
  Growth: ['Habits', 'Dreams', 'Goals', 'Projects', 'Weekly review'],
  Life: ['Meals', 'Groceries', 'Self care', 'Workouts', 'Journal', 'Notebook', 'Library', 'Sleep', 'Orchard', 'Breathe'],
  Settings: ['Customize', 'Account', 'Backup'],
};
const symbols = '⌂ ✧ ◫ ▦ ▤ ◷ ♢ ✿ ☆ ◎ ▱ ▥ ♨ ◇ ♡ ↗ ✎ ▧ ▥ ♧ ◌ ⚙ ☻ ⇩'.split(' ');
const nav = Object.values(groups).flat();

const PUBLIC_VIEWS = new Set(['Landing', 'Login', 'Signup', 'VerifyEmail', 'ForgotPassword', 'ResetPassword', 'Setup']);

// Application state
let db = createDefaultPlannerState();
let date = today();
let view = 'Landing';
let day = null;
let failed = false;
let noticeTimer = null;
let frame = null;
let artObserver = null;
let breathEnd = 0;
let breathMins = 1;
let waterPouring = false;
let waterPourTimer = null;
let bookId = '';
let previous = null;
let settingsTab = 'Appearance';
let habitFilter = 'all';
let xpPopHabitId = '';
let xpPopTimer = null;
let habitTimerId = '';
let habitTimerSecs = 600;
let habitTimerRunning = false;
let habitTimerInterval = null;
let railCollapsed = false;
let deferredInstallPrompt = null;
let pwaInstalled = false;
let handlingPopState = false;

function isStandalonePwa() {
  if (typeof window === 'undefined') return false;
  return (
    pwaInstalled ||
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

function isIosDevice() {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase());
}

function pushBackState(stateObj) {
  if (handlingPopState || typeof window === 'undefined' || !window.history?.pushState) return;
  try {
    window.history.pushState(stateObj, '');
  } catch {
    // Ignore history errors in restricted contexts
  }
}

function syncOfflineBar() {
  const bar = $('offlineBar');
  if (!bar) return;
  bar.hidden = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
}

async function installPwaApp() {
  if (!deferredInstallPrompt) {
    if (isIosDevice()) openIosInstallGuide();
    else toast('Use your browser menu to install Daynoura');
    return;
  }
  try {
    await deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      pwaInstalled = true;
      deferredInstallPrompt = null;
      toast('Daynoura installed');
      render();
    }
  } catch {
    toast('Could not open install prompt');
  }
}

function openIosInstallGuide() {
  popup(
    'Install Daynoura on iPhone / iPad',
    `<p>Add Daynoura to your home screen for a calm full-screen experience:</p>
     <ol style="padding-left:20px;line-height:1.8">
       <li>Tap the <strong>Share</strong> button in Safari.</li>
       <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
       <li>Tap <strong>Add</strong> to finish.</li>
     </ol>`
  );
}
try {
  railCollapsed = localStorage.getItem('daynoura-rail') === '1';
} catch {
  railCollapsed = false;
}

// Auth & sync runtime state
let currentSession = null;
let currentUser = null;
let guestMode = false;
let authBusy = false;
let authNotice = '';
let authError = '';
let authDraftName = '';
let authDraftEmail = '';
let pendingVerifyEmail = '';
let recoveryMode = false;
let lastSyncAt = null;
let migrationPromptOpen = false;
let syncState = getSyncState();
let userProfile = null;
let setupDraft = null;
let setupStep = 0;
let setupReturnView = 'Today';
let setupIsFirstRun = false;
let seenHour = new Date().getHours();
let lastStamp = Date.now() - 60000;

function currentScope() {
  return currentUser ? `user:${currentUser.id}` : 'guest';
}

function isProtectedAccessAllowed() {
  return Boolean(currentUser || guestMode);
}

// ============================================================================
// Storage & Sync
// ============================================================================
function warn(msg) {
  const el = $('warn');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
}

function toast(s) {
  const el = $('toast');
  if (!el) return;
  el.textContent = s;
  el.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

function save() {
  if (failed) return;
  // Keep legacy GlowPlanner.v2 key updated ONLY in guest/local mode so local data stays compatible
  // without leaking authenticated cloud data into the shared guest key.
  if (!currentUser) {
    try {
      localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(db));
      warn('');
    } catch {
      warn('Local storage full or unavailable. Download a backup before closing.');
    }
  }
  enqueueSnapshotSync(currentScope(), db, currentUser?.id || null).catch(() => {});
}

function syncStatusClass(status) {
  return `sync-pill sync-${String(status || 'saved-locally').toLowerCase().replace(/\s+/g, '-')}`;
}

onSyncStatus((next) => {
  syncState = next;
  const pill = $('syncPill');
  if (pill) {
    const label = formatSyncLabel(next);
    pill.textContent = label;
    pill.className = syncStatusClass(label);
  }
  const accountSync = $('accountSyncText');
  if (accountSync) {
    accountSync.textContent = `${formatSyncLabel(next)}${next.pendingCount ? ` (${next.pendingCount} pending)` : ''}`;
  }
});

function formatSyncLabel(st) {
  if (!isOnline()) return 'Offline';
  if (!currentUser) return 'Saved locally';
  if (st.status === 'Syncing') return 'Syncing…';
  if (st.status === 'Synced') return 'Synced';
  if (st.status === 'Sync failed') return 'Sync failed';
  return 'Saved locally';
}

// ============================================================================
// UI helpers (XSS-safe by default)
// ============================================================================
const btn = (s, action, cl = '', title = '') =>
  `<button type="button" class="${esc(cl)}" onclick="${action}" title="${esc(title)}">${s}</button>`;
const link = (s, v) => btn(esc(s), `go('${esc(v)}')`, 'mini');
const title = (s, a = '') => `<div class="title"><h2>${s}</h2>${a}</div>`;
const bar = (n) => `<div class="bar"><div style="width:${Math.max(0, Math.min(Number(n) || 0, 100))}%"></div></div>`;
const opts = (arr, i) =>
  arr.map((s, j) => `<option value="${j}" ${j === i ? 'selected' : ''}>${esc(s)}</option>`).join('');
const field = (n, label, v = '', t = 'text', extra = '') =>
  `<label>${label}<input name="${esc(n)}" type="${esc(t)}" value="${esc(v)}" ${extra}></label>`;
const area = (n, l, v = '', rows = 3) =>
  `<label>${l}<textarea name="${esc(n)}" rows="${rows}">${esc(v)}</textarea></label>`;

function popup(name, html, big = false) {
  const m = $('modal');
  const wasOpen = Boolean(m.open);
  m.className = big ? 'big' : '';
  m.innerHTML = title(name, btn('✕', 'closePop()', 'plain', 'Close')) + html;
  if (!wasOpen) {
    m.showModal();
    pushBackState({ daynouraOverlay: 'modal', view });
  }
}

function clearHabitTimer() {
  if (habitTimerInterval) {
    clearInterval(habitTimerInterval);
    habitTimerInterval = null;
  }
  habitTimerRunning = false;
}

function closePop() {
  clearHabitTimer();
  const m = $('modal');
  if (m) {
    m.classList.remove('book-dialog');
    m.style.removeProperty('--book-rim');
    if (m.open) m.close();
  }
}

function askConfirm(heading, message, confirmLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closePop();
      resolve(val);
    };
    popup(
      esc(heading),
      `<p>${esc(message)}</p><div class="row" style="margin-top:16px;justify-content:flex-end">
        <button type="button" id="cfCancel">Cancel</button>
        <button type="button" id="cfOk" class="${danger ? 'danger' : 'primary'}">${esc(confirmLabel)}</button>
      </div>`
    );
    $('cfCancel').onclick = () => finish(false);
    $('cfOk').onclick = () => finish(true);
    $('modal').oncancel = () => finish(false);
  });
}

function showNotice(heading, message) {
  popup(
    esc(heading),
    `<p>${esc(message)}</p><div class="row" style="margin-top:16px;justify-content:flex-end"><button type="button" class="primary" onclick="closePop()">OK</button></div>`
  );
}

function form(name, html, fn, extra = '') {
  popup(name, `<form id="editor">${html}<div class="row">${extra}<button class="primary">Save</button></div></form>`);
  $('editor').onsubmit = (e) => {
    e.preventDefault();
    const a = Object.fromEntries(new FormData(e.target));
    if (a.name !== undefined && !String(a.name).trim()) return;
    closePop();
    fn(a);
    commit();
  };
}

// ============================================================================
// Domain selectors
// ============================================================================
const read = (k) => db.days[k] || emptyDay();
const hab = (k) => db.habits.filter((h) => (!h.start || h.start <= k) && (!h.end || h.end > k));
const done = (h, d) =>
  h.type === 'water'
    ? d.water >= db.water
    : h.type === 'sleep'
      ? d.sleep >= db.sleep
      : h.type === 'journal'
        ? Boolean(d.note && d.note.trim())
        : Boolean(d.done[h.id]);
const num = (k) => hab(k).filter((h) => done(h, read(k))).length;
const items = (kind) => db.items.filter((x) => x.kind === kind);
const onDate = (kind, k = date) => items(kind).filter((x) => x.date === k).sort((a, b) => a.time.localeCompare(b.time));
const byId = (id) => db.items.find((x) => x.id === id);
const tasks = (k) => onDate('Tasks', k);
const complete = (a) => a.filter((x) => x.checked).length;
const xp = (k) => 10 * (num(k) + complete(tasks(k)) + read(k).care.length) + 5 * (read(k).breaths || 0);
const total = () => Object.keys(db.days).reduce((a, k) => a + xp(k), 0);

function streak(h, k = date) {
  let n = 0;
  if (!done(h, read(k))) k = add(k, -1);
  while (db.days[k] && done(h, read(k)) && hab(k).includes(h)) {
    n++;
    k = add(k, -1);
  }
  return n;
}

function theme() {
  const active = view === 'Setup' && setupDraft ? setupDraft : db;
  const z = active.dark;
  const h = hues[active.theme] ?? hues[11];
  const a = acc[active.theme] ?? acc[11];
  const s = document.body.style;
  for (const [k, v] of Object.entries({
    bg: `hsl(${h} 28% ${z ? 11 : 95}%)`,
    card: `hsl(${h} 23% ${z ? 17 : 99}%)`,
    ink: z ? '#faf5fc' : '#312c39',
    accent: z ? `color-mix(in srgb,${a} 64%,white)` : `color-mix(in srgb,${a} 75%,black)`,
  })) {
    s.setProperty(`--${k}`, v);
  }
  s.colorScheme = z ? 'dark' : 'light';
  document.body.classList.toggle('still', !active.motion);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', z ? '#171930' : '#f1eff6');
  }
}

function go(v, k = date) {
  closePop();
  closeDrawer();
  const prevView = view;
  // Protect planner views when signed out and not in explicit local guest mode
  if (!PUBLIC_VIEWS.has(v) && !isProtectedAccessAllowed()) {
    view = 'Landing';
  } else {
    view = v;
  }
  if (safeDate(k)) date = k;
  if (view !== prevView && !PUBLIC_VIEWS.has(view)) {
    pushBackState({ daynouraView: view, date });
  }
  render();
  window.scrollTo(0, 0);
}

function commit() {
  save();
  render();
}

function shift(n) {
  const d = dt(date);
  if (view === 'Month') {
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
  } else if (view === 'Year') {
    d.setDate(1);
    d.setFullYear(d.getFullYear() + n);
  } else {
    d.setDate(d.getDate() + n * (['Week', 'Weekly review', 'Habits'].includes(view) ? 7 : 1));
  }
  go(view, iso(d));
}

function goCurrentView(k) {
  go(view, k);
}

function navAuth(v) {
  authError = '';
  authNotice = '';
  go(v);
}

function setScene(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n >= scenes.length) return;
  db.scene = n;
  commit();
}

function pickSceneFromModal(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n >= scenes.length) return;
  db.scene = n;
  closePop();
  commit();
}

function setLight(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 3) return;
  db.light = n;
  commit();
}

function setMotion(checked) {
  db.motion = Boolean(checked);
  commit();
}

function setSettingsTab(tab) {
  if (!['Appearance', 'Profile', 'Planner'].includes(tab)) return;
  settingsTab = tab;
  render();
}

function toggleRail() {
  railCollapsed = !railCollapsed;
  try {
    localStorage.setItem('daynoura-rail', railCollapsed ? '1' : '0');
  } catch {
    // ignore storage errors
  }
  document.body.classList.toggle('rail-collapsed', railCollapsed);
  const btnEl = $('railToggleBtn');
  if (btnEl) {
    btnEl.innerHTML = navIcon(railCollapsed ? 'Expand' : 'Collapse', 16);
    btnEl.title = railCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    btnEl.setAttribute('aria-label', btnEl.title);
  }
}

function toggleDrawer() {
  const open = $('side').classList.toggle('open');
  $('sideBackdrop')?.classList.toggle('open', open);
  if (open) pushBackState({ daynouraOverlay: 'drawer', view });
}

function closeDrawer() {
  $('side')?.classList.remove('open');
  $('sideBackdrop')?.classList.remove('open');
}

function openScenePicker() {
  const lightIcons = ['AutoLight', 'Sun', 'Sunset', 'Moon'];
  const lightNames = ['Auto', 'Day', 'Sunset', 'Night'];
  popup(
    'Appearance & scene',
    `<p class="dim" style="margin-top:-4px">Pick a living landscape and time of day.</p>
     <div class="scene-grid">${scenes
       .map((_, i) => {
         const meta = SCENE_META[i];
         const sel = db.scene === i;
         return `<button type="button" class="scene-card ${sel ? 'selected' : ''}" onclick="pickSceneFromModal(${i})">
           <div class="scene-thumb-wrap">${scenePreviewSvg(i)}${sel ? `<span class="scene-check">${navIcon('Check', 14)}</span>` : ''}</div>
           <div class="scene-card-meta"><strong>${esc(meta.name)}</strong><span>${esc(meta.desc)}</span></div>
         </button>`;
       })
       .join('')}</div>
     <div class="light-seg">${lightNames
       .map(
         (lbl, i) =>
           `<button type="button" class="${db.light === i ? 'selected' : ''}" onclick="setLight(${i});openScenePicker()">${navIcon(lightIcons[i], 18)}<span>${esc(lbl)}</span></button>`
       )
       .join('')}</div>
     <div class="row">
       ${btn(db.dark ? 'Switch to light mode' : 'Switch to dark mode', 'toggleDark();openScenePicker()', 'mini')}
       ${btn('More themes', 'openAppearanceSettings()', 'primary mini')}
     </div>`,
    true
  );
}

function openAppearanceSettings() {
  closePop();
  settingsTab = 'Appearance';
  go('Customize');
}

function setLaunch(checked) {
  db.launch = Boolean(checked);
  save();
}

function setDayField(fieldName, value) {
  if (!day) return;
  if (fieldName === 'energy') {
    day.energy = Math.max(0, Math.min(100, Number(value) || 0));
  } else if (['memory', 'grateful', 'affirm'].includes(fieldName)) {
    day[fieldName] = String(value ?? '');
  } else {
    return;
  }
  save();
}

function weekstrip() {
  return `<div class="week">${week(date)
    .map((k) => btn(`<span>${esc(fmt(k, { weekday: 'short' }))}</span>${+k.slice(-2)}`, `goCurrentView('${k}')`, k === date ? 'primary' : 'plain'))
    .join('')}</div>`;
}

// ============================================================================
// Render shell
// ============================================================================
function render() {
  cancelAnimationFrame(frame);
  if (artObserver) {
    artObserver.disconnect();
    artObserver = null;
  }
  theme();

  const isPublic = PUBLIC_VIEWS.has(view);
  document.body.classList.toggle('public-mode', isPublic);
  document.body.classList.toggle('rail-collapsed', !isPublic && railCollapsed);
  document.body.classList.toggle('view-today', !isPublic && view === 'Today');

  if (isPublic) {
    $('side').innerHTML = '';
    $('topbar').innerHTML = '';
    const bn = $('bottomNav');
    if (bn) bn.innerHTML = '';
    closeDrawer();
    $('page').innerHTML = renderPublicPage();
    if ($('art')) startArt();
    bindPublicHandlers();
    return;
  }

  day = db.days[date] ??= emptyDay();

  $('side').innerHTML =
    `<div class="rail-head">
      <div class="brand-lockup" onclick="go('Index')"><b class="logo">Daynoura ✧</b><div class="brand-slogan">Light for your daily rhythm.</div></div>
      <button type="button" id="railToggleBtn" class="rail-toggle" onclick="toggleRail()" title="${railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}" aria-label="${railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}">${navIcon(railCollapsed ? 'Expand' : 'Collapse', 16)}</button>
    </div>` +
    `<button type="button" class="rail-search" onclick="findAll()" title="Search"><span class="nav-ico">${navIcon('Search', 17)}</span><span class="nav-lbl">Search</span></button>` +
    Object.entries(groups)
      .map(
        ([g, a]) =>
          `<small>${esc(g)}</small>` +
          a
            .map((v) =>
              `<button type="button" class="${v === view ? 'active' : ''}" onclick="go('${v}'${v === 'Today' ? ',today()' : ''})" title="${esc(v)}"><span class="nav-ico">${navIcon(v, 18)}</span><span class="nav-lbl">${esc(v)}</span></button>`
            )
            .join('')
      )
      .join('') +
    (currentUser
      ? `<small>Session</small><button type="button" onclick="doLogout()" title="Log out"><span class="nav-ico">${navIcon('Logout', 18)}</span><span class="nav-lbl">Log out</span></button>`
      : `<small>Cloud sync</small><button type="button" onclick="go('Login')" title="Sign in"><span class="nav-ico">${navIcon('Login', 18)}</span><span class="nav-lbl">Sign in</span></button>`);

  const syncText = formatSyncLabel(syncState);
  const syncClass = syncStatusClass(syncText);

  $('topbar').innerHTML = `
    <div class="flex" style="flex-wrap:nowrap">
      <button type="button" id="menu" class="icon-btn" onclick="toggleDrawer()" aria-label="Open menu">${navIcon('Menu', 18)}</button>
      <h2>${esc(view === 'Today' && date !== today() ? 'Day view' : view)}</h2>
    </div>
    <div class="date-nav">
      <button type="button" onclick="shift(-1)" aria-label="Previous day">${navIcon('ChevronLeft', 16)}</button>
      <input aria-label="Date" type="date" value="${esc(date)}" min="1000-01-01" max="9999-12-31" onchange="if(value&&validity.valid)goCurrentView(value)">
      <button type="button" onclick="shift(1)" aria-label="Next day">${navIcon('ChevronRight', 16)}</button>
      <button type="button" class="today-chip" onclick="go('Today',today())">Today</button>
    </div>
    <div class="top-actions">
      <button type="button" id="syncPill" class="${esc(syncClass)}" onclick="go('Account')" title="View sync status & account">${esc(syncText)}</button>
      <button type="button" class="icon-btn" onclick="toggleDark()" title="${db.dark ? 'Switch to light mode' : 'Switch to dark mode'}" aria-label="Toggle light and dark mode">${navIcon(db.dark ? 'Sun' : 'Moon', 17)}</button>
      <button type="button" class="icon-btn" onclick="setSettingsTab('Appearance');go('Customize')" title="Appearance & settings" aria-label="Appearance and settings">${navIcon('Palette', 17)}</button>
      <button type="button" id="desktopNewBtn" class="primary" onclick="quick()">${navIcon('Plus', 16)} New</button>
    </div>`;

  const bn = $('bottomNav');
  if (bn) {
    const isCal = ['Week', 'Month', 'Year', 'Daily plan'].includes(view);
    const isLib = ['Library', 'Journal', 'Notebook'].includes(view);
    const isSleep = view === 'Sleep';
    bn.innerHTML = `
      <button type="button" class="${view === 'Today' ? 'bnav-active' : ''}" onclick="go('Today',today())">${navIcon('Today', 20)}<span>Today</span></button>
      <button type="button" class="${isCal ? 'bnav-active' : ''}" onclick="go('Week')">${navIcon('Week', 20)}<span>Calendar</span></button>
      <div class="bnav-center">
        <button type="button" class="bnav-fab" onclick="quick()" aria-label="Add new entry">${navIcon('Plus', 19)}</button>
        <button type="button" class="bnav-more-under" onclick="toggleDrawer()" aria-label="More pages"><span>More</span></button>
      </div>
      <button type="button" class="${isLib ? 'bnav-active' : ''}" onclick="go('Library')">${navIcon('Library', 20)}<span>Library</span></button>
      <button type="button" class="${isSleep ? 'bnav-active' : ''}" onclick="go('Sleep')">${navIcon('Sleep', 20)}<span>Sleep</span></button>`;
  }

  $('page').innerHTML = pages();
  if ($('art')) startArt();
  if ($('arc')) sleepControl();
  if (view === 'Account') bindAccountHandlers();
  tick();
}

function toggleDark() {
  db.dark = !db.dark;
  commit();
}

document.addEventListener(
  'click',
  (e) => {
    if (e.target?.id === 'sideBackdrop') {
      closeDrawer();
      return;
    }
    if (!e.target.closest('aside,#menu,#bottomNav')) closeDrawer();
  },
  true
);

// ============================================================================
// Public Landing & Auth Views
// ============================================================================
function renderPublicPage() {
  if (view === 'Landing') return landingPage();
  if (view === 'Login') return loginPage();
  if (view === 'Signup') return signupPage();
  if (view === 'VerifyEmail') return verifyEmailPage();
  if (view === 'ForgotPassword') return forgotPasswordPage();
  if (view === 'ResetPassword') return resetPasswordPage();
  if (view === 'Setup') return setupPage();
  return landingPage();
}

function configNoticeBanner() {
  if (supabaseConfigError) {
    return `<div class="notice err">${esc(supabaseConfigError)}</div>`;
  }
  if (!isSupabaseConfigured) {
    return `<div class="notice">Cloud sync is optional and not configured yet. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in your <code>.env</code> file to enable accounts, or continue offline right now.</div>`;
  }
  return '';
}

function landingPage() {
  return `
    <div class="landing-wrap">
      <div class="landing-nav">
        <b class="logo" style="padding:0">Daynoura ✧</b>
        <div class="flex">
          ${btn(db.dark ? '☼ Light' : '☾ Dark', 'toggleDark()', 'mini')}
          ${btn('Log in', "go('Login')", 'mini')}
          ${btn('Create account', "go('Signup')", 'primary mini')}
        </div>
      </div>

      ${configNoticeBanner()}

      <section class="landing-hero">
        <canvas id="art"></canvas>
        <div id="sky">
          <h1>Daynoura</h1>
          <p class="hero-slogan">Light for your daily rhythm.</p>
          <p class="hero-desc">Track habits, water, sleep, journal notes, goals, dreams, and reading offline-first — with optional encrypted-in-transit Supabase cloud sync protected by Row Level Security.</p>
          <div class="flex landing-actions">
            ${btn('Create free account', "go('Signup')", 'primary')}
            ${btn('Log in', "go('Login')")}
            ${btn('Continue offline', 'enterGuestMode()')}
          </div>
        </div>
        <div hidden id="hint"></div>
      </section>

      <div class="three" style="margin-top:20px">
        <article>
          <span class="feature-icon">✦</span>
          <h3>Living scenes</h3>
          <p class="dim">Five animated landscapes — Christmas village, Night sky, Meadow, Coral reef, and Koi pond — lighting up as you complete your habits.</p>
        </article>
        <article>
          <span class="feature-icon">◌</span>
          <h3>Offline-first always</h3>
          <p class="dim">Every entry saves immediately to IndexedDB on your device and queues securely for sync whenever you reconnect.</p>
        </article>
        <article>
          <span class="feature-icon">♡</span>
          <h3>Private by design</h3>
          <p class="dim">Each user account is isolated with PostgreSQL Row Level Security. Export your JSON or delete all your data anytime.</p>
        </article>
      </div>

      <div class="footer-links">
        <span>Daynoura · Light for your daily rhythm.</span>
        <div class="flex">
          ${btn('Privacy Policy', 'openPrivacy()', 'plain mini')}
          ${btn('Terms of Service', 'openTerms()', 'plain mini')}
        </div>
      </div>
    </div>`;
}

function authAlerts() {
  let out = configNoticeBanner();
  if (authError) out += `<div class="notice err" role="alert">${esc(authError)}</div>`;
  if (authNotice) out += `<div class="notice ok" role="status">${esc(authNotice)}</div>`;
  return out;
}

function loginPage() {
  return `
    <div class="auth-wrap">
      <div class="row" style="margin-bottom:14px">
        <div class="brand-lockup" onclick="go('Landing')"><b class="logo">Daynoura ✧</b><div class="brand-slogan">Light for your daily rhythm.</div></div>
        ${btn('← Back', "go('Landing')", 'mini')}
      </div>
      <article>
        <h2>Log in</h2>
        <p class="dim">Access your private planner across devices.</p>
        ${authAlerts()}
        <form id="loginForm">
          ${field('email', 'Email', authDraftEmail, 'email', 'required autocomplete="email" maxlength="254"')}
          ${field('password', 'Password', '', 'password', 'required autocomplete="current-password"')}
          <button type="submit" class="primary" style="width:100%" ${authBusy || !isSupabaseConfigured ? 'disabled' : ''}>${authBusy ? 'Signing in…' : 'Log in'}</button>
        </form>
        <div class="row" style="margin-top:14px">
          ${btn('Forgot password?', "navAuth('ForgotPassword')", 'plain mini')}
          ${btn('Create account', "navAuth('Signup')", 'plain mini')}
        </div>
        <div style="margin-top:14px;border-top:var(--line);padding-top:12px">
          <small>Coming soon (disabled until email auth is verified): Google login, GitHub login, Passkeys, MFA.</small>
        </div>
        <div class="center" style="margin-top:12px">${btn('Use locally without an account', 'enterGuestMode()', 'plain mini')}</div>
      </article>
      <div class="footer-links">
        ${btn('Privacy Policy', 'openPrivacy()', 'plain mini')}
        ${btn('Terms of Service', 'openTerms()', 'plain mini')}
      </div>
    </div>`;
}

function signupPage() {
  return `
    <div class="auth-wrap">
      <div class="row" style="margin-bottom:14px">
        <div class="brand-lockup" onclick="go('Landing')"><b class="logo">Daynoura ✧</b><div class="brand-slogan">Light for your daily rhythm.</div></div>
        ${btn('← Back', "go('Landing')", 'mini')}
      </div>
      <article>
        <h2>Create your account</h2>
        <p class="dim">Your planner data is private to your account only.</p>
        ${authAlerts()}
        <form id="signupForm">
          ${field('displayName', 'Display name (optional)', authDraftName, 'text', 'maxlength="64" autocomplete="name"')}
          ${field('email', 'Email', authDraftEmail, 'email', 'required autocomplete="email" maxlength="254"')}
          ${field('password', 'Password (min 10 chars, upper, lower, number)', '', 'password', 'required minlength="10" autocomplete="new-password"')}
          ${field('confirm', 'Confirm password', '', 'password', 'required minlength="10" autocomplete="new-password"')}
          <button type="submit" class="primary" style="width:100%" ${authBusy || !isSupabaseConfigured ? 'disabled' : ''}>${authBusy ? 'Creating account…' : 'Create account'}</button>
        </form>
        <div class="row" style="margin-top:14px">
          <small>Already have an account?</small>
          ${btn('Log in', "navAuth('Login')", 'plain mini')}
        </div>
      </article>
      <div class="footer-links">
        ${btn('Privacy Policy', 'openPrivacy()', 'plain mini')}
        ${btn('Terms of Service', 'openTerms()', 'plain mini')}
      </div>
    </div>`;
}

function verifyEmailPage() {
  return `
    <div class="auth-wrap">
      <article>
        <h2>Verify your email</h2>
        <p>We sent a confirmation link to <strong>${esc(pendingVerifyEmail || 'your email address')}</strong>. Open the link to activate your account, then return to log in.</p>
        ${authAlerts()}
        <div class="flex" style="margin-top:16px">
          ${btn('Resend email', 'doResendVerification()', '')}
          ${btn('Back to log in', "navAuth('Login')", 'primary')}
        </div>
      </article>
    </div>`;
}

function forgotPasswordPage() {
  return `
    <div class="auth-wrap">
      <div class="row" style="margin-bottom:14px">
        <div class="brand-lockup" onclick="go('Landing')"><b class="logo">Daynoura ✧</b><div class="brand-slogan">Light for your daily rhythm.</div></div>
        ${btn('← Back', "go('Login')", 'mini')}
      </div>
      <article>
        <h2>Forgot password</h2>
        <p class="dim">Enter your email and we will send a password reset link if an account exists.</p>
        ${authAlerts()}
        <form id="forgotForm">
          ${field('email', 'Email', '', 'email', 'required autocomplete="email" maxlength="254"')}
          <button type="submit" class="primary" style="width:100%" ${authBusy || !isSupabaseConfigured ? 'disabled' : ''}>Send reset link</button>
        </form>
      </article>
    </div>`;
}

function resetPasswordPage() {
  return `
    <div class="auth-wrap">
      <article>
        <h2>Set a new password</h2>
        <p class="dim">Choose a strong new password for your Daynoura account.</p>
        ${authAlerts()}
        <form id="resetForm">
          ${field('password', 'New password (min 10 chars, upper, lower, number)', '', 'password', 'required minlength="10" autocomplete="new-password"')}
          ${field('confirm', 'Confirm new password', '', 'password', 'required minlength="10" autocomplete="new-password"')}
          <button type="submit" class="primary" style="width:100%" ${authBusy ? 'disabled' : ''}>Update password</button>
        </form>
      </article>
    </div>`;
}

function bindPublicHandlers() {
  const loginForm = $('loginForm');
  if (loginForm) {
    loginForm.onsubmit = async (e) => {
      e.preventDefault();
      authError = '';
      authNotice = '';
      const a = Object.fromEntries(new FormData(e.target));
      authDraftEmail = String(a.email || '').trim();
      authBusy = true;
      render();
      try {
        const res = await signInWithEmail(a.email, a.password);
        if (!res.ok) {
          authError = res.error;
          return;
        }
        await handleAuthenticatedSession(res.session);
      } catch {
        authError = 'Could not sign in right now. Please try again.';
      } finally {
        authBusy = false;
        if (PUBLIC_VIEWS.has(view)) render();
      }
    };
  }

  const signupForm = $('signupForm');
  if (signupForm) {
    signupForm.onsubmit = async (e) => {
      e.preventDefault();
      authError = '';
      authNotice = '';
      const a = Object.fromEntries(new FormData(e.target));
      authDraftName = String(a.displayName || '');
      authDraftEmail = String(a.email || '').trim();
      if (a.password !== a.confirm) {
        authError = 'Passwords do not match.';
        render();
        return;
      }
      const pwErr = validatePassword(a.password);
      if (pwErr) {
        authError = pwErr;
        render();
        return;
      }
      authBusy = true;
      render();
      try {
        const res = await signUpWithEmail(a.email, a.password, a.displayName);
        if (!res.ok) {
          authError = res.error;
          return;
        }
        pendingVerifyEmail = authDraftEmail.toLowerCase();
        if (res.needsVerification) {
          authNotice = 'If this email can be registered, a verification link has been sent.';
          view = 'VerifyEmail';
        } else {
          const s = await getCurrentSession();
          if (s) {
            await setMeta(`needsSetup:${s.user.id}`, '1');
            if (authDraftName.trim()) await setMeta(`pendingName:${s.user.id}`, authDraftName.trim().slice(0, 64));
            await handleAuthenticatedSession(s);
          }
        }
      } catch {
        authError = 'Could not create your account right now. Please try again.';
      } finally {
        authBusy = false;
        if (PUBLIC_VIEWS.has(view)) render();
      }
    };
  }

  const forgotForm = $('forgotForm');
  if (forgotForm) {
    forgotForm.onsubmit = async (e) => {
      e.preventDefault();
      authError = '';
      authNotice = '';
      const a = Object.fromEntries(new FormData(e.target));
      authBusy = true;
      render();
      const res = await requestPasswordReset(a.email);
      authBusy = false;
      if (res.ok) authNotice = res.message;
      else authError = res.error;
      render();
    };
  }

  const resetForm = $('resetForm');
  if (resetForm) {
    resetForm.onsubmit = async (e) => {
      e.preventDefault();
      authError = '';
      authNotice = '';
      const a = Object.fromEntries(new FormData(e.target));
      if (a.password !== a.confirm) {
        authError = 'Passwords do not match.';
        render();
        return;
      }
      authBusy = true;
      render();
      const res = await updatePassword(a.password);
      authBusy = false;
      if (!res.ok) {
        authError = res.error;
        render();
        return;
      }
      recoveryMode = false;
      authNotice = 'Your password has been updated.';
      toast('Password updated');
      const s = await getCurrentSession();
      if (s) await handleAuthenticatedSession(s);
      else go('Login');
    };
  }
}

async function doResendVerification() {
  if (!pendingVerifyEmail) {
    authError = 'Return to signup or login to enter your email.';
    render();
    return;
  }
  const res = await resendVerificationEmail(pendingVerifyEmail);
  if (res.ok) authNotice = 'Verification email sent.';
  else authError = res.error;
  render();
}

async function enterGuestMode() {
  guestMode = true;
  currentUser = null;
  currentSession = null;
  const cached = await loadLocalState('guest');
  const legacy = readLegacyLocalData();
  if (legacy) db = legacy;
  else if (cached?.data && validatePlannerData(cached.data)) db = cached.data;
  else db = createDefaultPlannerState();
  view = db.launch ? 'Index' : 'Today';
  render();
}

async function handleAuthenticatedSession(session) {
  currentSession = session;
  currentUser = session?.user || null;
  guestMode = false;
  if (!currentUser) return;

  const scope = `user:${currentUser.id}`;
  const localRec = await loadLocalState(scope);
  let baseState = localRec?.data && validatePlannerData(localRec.data) ? localRec.data : createDefaultPlannerState();
  let hasRemoteData = false;

  try {
    userProfile = await fetchOwnProfile(currentUser.id);
    if (isOnline()) {
      const pulled = await pullFullStateFromSupabase(currentUser.id, baseState, localRec?.updatedAt || null);
      hasRemoteData = Boolean(pulled.hasRemoteData);
      if (pulled.state && validatePlannerData(pulled.state)) {
        baseState = pulled.state;
        await saveLocalState(scope, baseState, pulled.remoteUpdatedAt || new Date().toISOString());
      }
      await refreshPendingCount(scope);
      if (syncState.pendingCount > 0) {
        flushSyncQueue(scope, currentUser.id, () => db).catch(() => {});
      }
    }
  } catch {
    warn('Working offline — showing your last locally saved planner.');
  }

  db = baseState;
  const pendingName = await getMeta(`pendingName:${currentUser.id}`);
  if (!String(db.name || '').trim()) {
    const resolvedName = pendingName || greetingName();
    if (resolvedName) db.name = String(resolvedName).slice(0, 64);
  }
  lastSyncAt = await getMeta(`lastSync:${scope}`);

  if (recoveryMode) {
    view = 'ResetPassword';
    render();
    return;
  }

  const needsSetupFlag = (await getMeta(`needsSetup:${currentUser.id}`)) === '1';
  const setupDoneFlag = (await getMeta(`setupDone:${currentUser.id}`)) === '1';
  const isBrandNewAccount = !hasRemoteData && !localRec?.data && !setupDoneFlag;

  if (needsSetupFlag || isBrandNewAccount) {
    setupIsFirstRun = true;
    setup(0);
    return;
  }

  view = db.launch ? 'Index' : 'Today';
  render();

  // Check if local GlowPlanner.v2 data exists and hasn't been offered for migration yet
  await maybePromptMigration(currentUser.id);
}

async function doLogout() {
  const confirmed = await askConfirm('Log out', 'Are you sure you want to log out of your Daynoura account?', 'Log out');
  if (!confirmed) return;
  await signOutAccount();
  currentSession = null;
  currentUser = null;
  userProfile = null;
  guestMode = false;
  db = createDefaultPlannerState();
  day = null;
  authNotice = '';
  authError = '';
  view = 'Landing';
  render();
  toast('Logged out');
}

// ============================================================================
// Migration Flow (GlowPlanner.v2 -> Supabase account, idempotent)
// ============================================================================
async function maybePromptMigration(userId) {
  if (migrationPromptOpen) return;
  const legacy = readLegacyLocalData();
  if (!hasMeaningfulPlannerData(legacy)) return;
  const status = await getMeta(`migrated:${userId}`);
  if (status === 'imported' || status === 'skipped') return;

  migrationPromptOpen = true;
  popup(
    'Import local planner data?',
    `<p>We found existing planner entries saved locally on this browser (<code>GlowPlanner.v2</code>).</p>
     <p class="dim">Importing merges them securely into your account using deterministic IDs so re-running never creates duplicates.</p>
     <div class="flex" style="margin-top:16px;justify-content:flex-end">
       <button type="button" id="migSkip">Skip</button>
       <button type="button" id="migExport">Export first</button>
       <button type="button" id="migImport" class="primary">Import into account</button>
     </div>`
  );

  $('migSkip').onclick = async () => {
    await setMeta(`migrated:${userId}`, 'skipped');
    migrationPromptOpen = false;
    closePop();
  };
  $('migExport').onclick = () => {
    downloadJson(legacy, `Daynoura-Local-Before-Import-${today()}.json`);
    toast('Local backup exported');
  };
  $('migImport').onclick = async () => {
    const btnEl = $('migImport');
    btnEl.disabled = true;
    btnEl.textContent = 'Importing…';
    try {
      const merged = mergeLocalIntoCurrent(db, legacy);
      db = merged;
      await saveLocalState(`user:${userId}`, db);
      await pushFullStateToSupabase(db, userId);
      await setMeta(`migrated:${userId}`, 'imported');
      await setMeta(`lastSync:user:${userId}`, new Date().toISOString());
      lastSyncAt = new Date().toISOString();
      migrationPromptOpen = false;
      closePop();
      render();
      toast('Local data imported safely');
    } catch {
      btnEl.disabled = false;
      btnEl.textContent = 'Import into account';
      toast('Import failed — please try again online');
    }
  };
  $('modal').onclose = () => {
    migrationPromptOpen = false;
  };
}

function mergeLocalIntoCurrent(current, legacy) {
  const out = structuredClone(current);
  if (!out.name && legacy.name) out.name = legacy.name;

  const habitMap = new Map(out.habits.map((h) => [h.id, h]));
  for (const h of legacy.habits || []) {
    if (!habitMap.has(h.id)) habitMap.set(h.id, h);
  }
  out.habits = Array.from(habitMap.values());

  const itemMap = new Map(out.items.map((x) => [x.id, x]));
  for (const x of legacy.items || []) {
    if (!itemMap.has(x.id)) itemMap.set(x.id, x);
  }
  out.items = Array.from(itemMap.values());

  for (const [k, ld] of Object.entries(legacy.days || {})) {
    const existing = out.days[k] || emptyDay();
    out.days[k] = {
      ...existing,
      ...ld,
      done: { ...(existing.done || {}), ...(ld.done || {}) },
      care: Array.from(new Set([...(existing.care || []), ...(ld.care || [])])),
      water: Math.max(existing.water || 0, ld.water || 0),
      sleep: existing.sleep ?? ld.sleep ?? null,
      note: existing.note || ld.note || '',
      memory: existing.memory || ld.memory || '',
      grateful: existing.grateful || ld.grateful || '',
    };
  }

  for (const [wk, r] of Object.entries(legacy.reviews || {})) {
    out.reviews[wk] = { ...(r || {}), ...(out.reviews[wk] || {}) };
  }
  return out;
}

// ============================================================================
// Account Settings, Export, Deletion, Legal Modals
// ============================================================================
function accountPage() {
  const caps = getAuthCapabilities();
  const email = currentUser?.email || '';
  const tz = userProfile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const displayName = userProfile?.display_name || db.name || String(currentUser?.user_metadata?.display_name || '').trim().slice(0, 64);
  const syncText = `${formatSyncLabel(syncState)}${syncState.pendingCount ? ` (${syncState.pendingCount} pending)` : ''}`;

  if (!currentUser) {
    return `
      <div class="two">
        <article>
          ${title('Account & cloud sync')}
          <p class="dim">You are currently using Daynoura locally on this device. All changes save to IndexedDB and <code>GlowPlanner.v2</code>.</p>
          ${configNoticeBanner()}
          <div class="flex" style="margin-top:12px">
            ${btn('Create account', "go('Signup')", 'primary')}
            ${btn('Log in', "go('Login')")}
            ${btn('Export local JSON', 'backup()')}
          </div>
        </article>
        <article>
          ${title('Privacy & stored data')}
          <p class="dim">In local mode, no planner entries leave your browser. No analytics or third-party tracking scripts are loaded.</p>
          <div class="flex">
            ${btn('Privacy Policy', 'openPrivacy()', 'mini')}
            ${btn('Terms of Service', 'openTerms()', 'mini')}
          </div>
        </article>
      </div>`;
  }

  return `
    <div class="two">
      <article>
        ${title('Profile')}
        <p><small>Signed in as</small><br><strong>${esc(email)}</strong></p>
        <form id="profileForm">
          ${field('displayName', 'Display name', displayName, 'text', 'maxlength="64"')}
          ${field('timezone', 'Timezone', tz, 'text', 'maxlength="64"')}
          <div class="row">
            <button type="submit" class="primary">Save profile</button>
            ${btn('Log out', 'doLogout()')}
          </div>
        </form>
      </article>

      <article>
        ${title('Sync & offline status')}
        <p><strong id="accountSyncText">${esc(syncText)}</strong></p>
        <p class="dim">Strategy: offline-first with IndexedDB queue and last-write-wins using <code>updated_at</code> timestamps. Conflicting edits are backed up rather than silently deleted.</p>
        ${lastSyncAt ? `<small>Last synced: ${esc(new Date(lastSyncAt).toLocaleString())}</small>` : ''}
        ${syncState.lastError ? `<div class="notice err">${esc(syncState.lastError)}</div>` : ''}
        <div class="flex" style="margin-top:12px">
          ${btn('Sync now', 'manualSyncNow()', 'primary')}
          ${btn('View conflicts', 'openConflicts()')}
          ${btn('Import local GlowPlanner.v2', 'manualMigration()')}
        </div>
      </article>

      <article>
        ${title('Change password')}
        <p class="dim">Re-authentication is required before changing your password.</p>
        <form id="changePwForm">
          ${field('currentPassword', 'Current password', '', 'password', 'required autocomplete="current-password"')}
          ${field('newPassword', 'New password (min 10 chars, upper, lower, number)', '', 'password', 'required minlength="10" autocomplete="new-password"')}
          <button type="submit" class="primary">Update password</button>
        </form>
      </article>

      <article>
        ${title('Data & privacy')}
        <p class="dim">Download a JSON copy of your account data at any time. No third-party analytics run unless you explicitly opt in.</p>
        <label><input type="checkbox" id="analyticsOptIn" ${db.analyticsEnabled ? 'checked' : ''}> Optional privacy-respecting analytics (off by default)</label>
        <div class="flex" style="margin-top:10px">
          ${btn('Export my data (JSON)', 'doAccountExport()', 'primary')}
          ${btn('Privacy Policy', 'openPrivacy()', 'mini')}
          ${btn('Terms of Service', 'openTerms()', 'mini')}
        </div>
        <div style="margin-top:18px;padding-top:14px;border-top:var(--line)">
          <h3>Delete account</h3>
          <p class="dim">Permanently removes your planner records from Supabase and clears your local account cache.</p>
          ${btn('Delete account…', 'openDeleteAccountModal()', 'danger')}
        </div>
      </article>

      <article class="wide">
        ${title('Security roadmap')}
        <p class="dim">These sign-in methods are intentionally kept disabled until email authentication is verified in production.</p>
        <div class="future-row"><span>Google login (OAuth)</span><span class="muted-tag">${caps.googleLogin ? 'Enabled' : 'Planned'}</span></div>
        <div class="future-row"><span>GitHub login (OAuth)</span><span class="muted-tag">${caps.githubLogin ? 'Enabled' : 'Planned'}</span></div>
        <div class="future-row"><span>Passkeys (WebAuthn)</span><span class="muted-tag">${caps.passkeys ? 'Enabled' : 'Planned'}</span></div>
        <div class="future-row"><span>Multi-factor authentication (TOTP)</span><span class="muted-tag">${caps.mfa ? 'Enabled' : 'Planned'}</span></div>
        <div class="future-row"><span>Login activity &amp; session management</span><span class="muted-tag">${caps.sessionManagement ? 'Enabled' : 'Planned'}</span></div>
      </article>
    </div>`;
}

function bindAccountHandlers() {
  const pf = $('profileForm');
  if (pf) {
    pf.onsubmit = async (e) => {
      e.preventDefault();
      const a = Object.fromEntries(new FormData(e.target));
      const res = await updateOwnProfile(currentUser.id, { displayName: a.displayName, timezone: a.timezone });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      db.name = String(a.displayName || '').trim().slice(0, 64);
      userProfile = { ...(userProfile || {}), display_name: db.name, timezone: a.timezone };
      save();
      toast('Profile saved');
      render();
    };
  }

  const pwf = $('changePwForm');
  if (pwf) {
    pwf.onsubmit = async (e) => {
      e.preventDefault();
      const a = Object.fromEntries(new FormData(e.target));
      const check = await reauthenticateWithPassword(currentUser.email, a.currentPassword);
      if (!check.ok) {
        toast(check.error);
        return;
      }
      const res = await updatePassword(a.newPassword);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      e.target.reset();
      toast('Password updated');
    };
  }

  const ao = $('analyticsOptIn');
  if (ao) {
    ao.onchange = () => {
      db.analyticsEnabled = ao.checked;
      save();
      toast(ao.checked ? 'Analytics preference saved (none active)' : 'Analytics disabled');
    };
  }
}

async function manualSyncNow() {
  if (!currentUser) return;
  await enqueueSnapshotSync(currentScope(), db, currentUser.id);
  await flushSyncQueue(currentScope(), currentUser.id, () => db);
  lastSyncAt = await getMeta(`lastSync:${currentScope()}`);
  toast(formatSyncLabel(getSyncState()));
  if (view === 'Account') render();
}

async function manualMigration() {
  if (!currentUser) return;
  await setMeta(`migrated:${currentUser.id}`, 'pending');
  const legacy = readLegacyLocalData();
  if (!hasMeaningfulPlannerData(legacy)) {
    toast('No local GlowPlanner.v2 entries found');
    return;
  }
  await maybePromptMigration(currentUser.id);
}

async function openConflicts() {
  const list = await listConflicts(currentScope());
  if (!list.length) {
    popup('Sync conflicts', '<p class="dim">No conflict snapshots saved. Your local and cloud records are clean.</p>');
    return;
  }
  popup(
    'Saved conflict snapshots',
    list
      .map(
        (c) => `<div class="notice"><strong>Kept: ${esc(c.winner)}</strong><br><small>Local: ${esc(c.localUpdatedAt)} · Cloud: ${esc(c.remoteUpdatedAt)}</small><br><small>${esc(c.note || '')}</small></div>`
      )
      .join('')
  );
}

async function doAccountExport() {
  toast('Preparing export…');
  const data = await exportAccountData(currentUser?.id || null, db);
  downloadJson(data, `Daynoura-Account-Export-${today()}.json`);
  toast('Account export downloaded');
}

function openDeleteAccountModal() {
  popup(
    'Delete account & data',
    `<p>This permanently deletes your habits, journals, water and sleep logs, tasks, goals, dreams, library books, and settings.</p>
     <form id="deleteAccForm">
       ${field('password', 'Confirm your current password', '', 'password', 'required autocomplete="current-password"')}
       ${field('confirmText', 'Type DELETE to confirm', '', 'text', 'required autocomplete="off" placeholder="DELETE"')}
       <div class="row" style="justify-content:flex-end">
         <button type="button" onclick="closePop()">Cancel</button>
         <button type="submit" class="danger">Permanently delete</button>
       </div>
     </form>`
  );

  $('deleteAccForm').onsubmit = async (e) => {
    e.preventDefault();
    const a = Object.fromEntries(new FormData(e.target));
    if (String(a.confirmText || '').trim() !== 'DELETE') {
      toast('Type DELETE exactly to confirm');
      return;
    }
    const reauth = await reauthenticateWithPassword(currentUser.email, a.password);
    if (!reauth.ok) {
      toast(reauth.error);
      return;
    }
    const res = await deleteAccountAndData(currentUser);
    closePop();
    if (!res.ok) {
      showNotice('Deletion failed', res.error);
      return;
    }
    currentUser = null;
    currentSession = null;
    userProfile = null;
    guestMode = false;
    db = createDefaultPlannerState();
    view = 'Landing';
    render();
    showNotice('Account deleted', res.message);
  };
}

function openPrivacy() {
  popup(
    'Privacy Policy',
    `<p><strong>Offline-first &amp; ad-free:</strong> Guest data stays inside your device storage (IndexedDB / localStorage). Optional cloud accounts sync securely to Supabase PostgreSQL with Row Level Security so only your account can read or edit your records.</p>
     <p><strong>No ads or silent tracking:</strong> Optional analytics are off by default, and Daynoura never sells your data or asks for camera, microphone, location, or contacts permissions.</p>
     <div class="flex" style="margin-top:12px">
       <a class="mini" href="/privacy" target="_blank" rel="noopener">Open full Privacy Policy</a>
       <a class="mini" href="/delete-account" target="_blank" rel="noopener">Account deletion guide</a>
     </div>`,
    true
  );
}

function openTerms() {
  popup(
    'Terms of Service',
    `<p>You retain full ownership of all habits, tasks, notes, books, and journal entries you write in Daynoura and may export or delete them anytime.</p>
     <p>Sleep, water, mood, and breathing tools are for everyday personal reflection only and are not medical advice.</p>
     <div class="flex" style="margin-top:12px">
       <a class="mini" href="/terms" target="_blank" rel="noopener">Open full Terms of Service</a>
     </div>`,
    true
  );
}

function downloadJson(obj, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ============================================================================
// Planner CRUD & Widgets (original Glow Planner preserved, XSS-hardened)
// ============================================================================
function quick() {
  popup(
    'Add to planner',
    '<div class="two">' +
      [
        'Tasks',
        'Events',
        'Goals',
        'Dreams',
        'Projects',
        'Library',
        'Notebook',
        'Meals',
        'Workouts',
        'Groceries',
        'Self care',
        'Important dates',
      ]
        .map((v) => btn(`＋ ${esc(v)}`, `edit('${v}')`))
        .join('') +
      btn('＋ Habit', 'habitEdit()') +
      '</div>'
  );
}

function edit(rawKind, rawId = '', k = date) {
  const kind = sanitizeItemKind(rawKind);
  if (!kind) return;
  const id = rawId ? safeId(rawId) : '';
  const safeK = safeDate(k) ? k : date;

  const x = (id && byId(id)) || {
    name: '',
    date: safeK,
    time: '',
    note: '',
    value: 0,
    target: kind === 'Library' ? 250 : 100,
    unit: '',
    tag: '',
    rate: 20,
  };
  const book = kind === 'Library';
  const metric = ['Goals', 'Projects', 'Library'].includes(kind);
  const timed = ['Tasks', 'Events', 'Workouts', 'Meals', 'Important dates'].includes(kind);

  form(
    esc(kind),
    field('name', book ? 'Book title' : 'Name', x.name, 'text', 'required maxlength="120"') +
      field('date', metric ? 'Start date' : 'Date', x.date, 'date', 'required min="1000-01-01" max="9999-12-31"') +
      (timed ? field('time', 'Time', x.time, 'time', kind === 'Events' ? 'required' : '') : '') +
      field(
        'tag',
        book
          ? 'Author'
          : kind === 'Meals'
            ? 'Meal · breakfast, lunch, dinner…'
            : kind === 'Groceries'
              ? 'Quantity'
              : kind === 'Workouts'
                ? 'Duration / sets'
                : 'Category or project',
        x.tag,
        'text',
        'maxlength="120"'
      ) +
      (metric
        ? field('target', book ? 'Total pages' : 'Target', x.target, 'number', 'min="1" required') +
          field('value', book ? 'Pages read' : 'Current progress', x.value, 'number', 'min="0" required') +
          (book ? field('rate', 'Pages per day', x.rate, 'number', 'min="1" required') : field('unit', 'Unit', x.unit, 'text', 'maxlength="40"'))
        : '') +
      area('note', book ? 'Reading notes' : 'Notes', x.note),
    (a) => {
      const target = Math.max(1, Number(a.target || 100));
      const o = {
        ...x,
        ...a,
        id: id || uid(),
        kind,
        target,
        value: Math.max(0, Math.min(Number(a.value || 0), target)),
        rate: Math.max(1, Number(a.rate || 20)),
      };
      if (id && byId(id)) Object.assign(x, o);
      else db.items.push(o);
      toast(`Saved · ${kind}`);
    },
    id ? btn('Delete', `removeItem('${id}')`, 'mini') : ''
  );
}

async function removeItem(rawId) {
  const id = safeId(rawId);
  if (!id) return;
  const target = byId(id);
  if (!target) return;
  const ok = await askConfirm('Delete entry', 'Delete this entry from your planner?', 'Delete', true);
  if (!ok) return;
  db.items = db.items.filter((x) => x.id !== id);
  commit();
  if (currentUser) {
    deleteRemoteItemByClientId(target.kind, id, currentUser.id).catch(() => {});
  }
}

function toggle(rawId) {
  const id = safeId(rawId);
  const x = id ? byId(id) : null;
  if (!x) return;
  if (x.kind === 'Self care') {
    const removing = day.care.includes(id);
    day.care = removing ? day.care.filter((i) => i !== id) : [...day.care, id];
    if (removing && currentUser) {
      deleteRemoteSelfCareLog(id, date, currentUser.id).catch(() => {});
    }
  } else {
    x.checked = !x.checked;
  }
  commit();
}

function step(rawId, n) {
  const id = safeId(rawId);
  const x = id ? byId(id) : null;
  if (!x) return;
  x.value = Math.max(0, Math.min(x.target, x.value + n));
  commit();
}

function entry(x, carry = false) {
  const id = safeId(x.id);
  const kind = sanitizeItemKind(x.kind);
  if (!id || !kind) return '';
  const metric = ['Goals', 'Projects'].includes(kind);
  const c = kind === 'Self care' ? day.care.includes(id) : Boolean(x.checked);
  return `<div class="item">
    ${metric ? '' : btn(c ? '✓' : '', `toggle('${id}')`, `check ${c ? 'checked' : ''}`, `Toggle ${x.name}`)}
    <div class="grow">
      <div class="${c ? 'done' : ''}">${esc(x.name)}</div>
      <small>${esc([carry || ['Important dates', 'Notebook', 'Groceries'].includes(kind) ? x.date : '', x.time, x.tag].filter(Boolean).join(' · '))}</small>
      ${x.note ? `<div style="white-space:pre-wrap" class="dim">${esc(x.note)}</div>` : ''}
      ${metric ? bar(pct(x.value, x.target)) + `<small>${esc(x.value)} / ${esc(x.target)} ${esc(x.unit)} · ${pct(x.value, x.target)}%</small>` : ''}
    </div>
    ${metric ? btn('−', `step('${id}',-1)`, 'mini') + btn('+1', `step('${id}',1)`, 'mini') : ''}
    ${carry ? btn('Move', `moveItemToToday('${id}')`, 'mini') : ''}
    ${btn('⋯', `edit('${kind}','${id}')`, 'plain', 'Edit or delete')}
  </div>`;
}

function moveItemToToday(rawId) {
  const x = byId(safeId(rawId));
  if (!x) return;
  x.date = date;
  commit();
}

function card(kind, a, heading = kind, k = date) {
  const sk = sanitizeItemKind(kind);
  const sd = safeDate(k) ? k : date;
  return `<article>${title(heading, sk ? btn('＋', `edit('${sk}','','${sd}')`, 'mini', `Add ${sk}`) : '')}${
    a.length ? a.map((x) => entry(x)).join('') : '<small>No entries yet</small>'
  }</article>`;
}

const HABIT_ACTIONS_KEY = 'daynoura-habit-actions';

function loadHabitActionPrefs() {
  try {
    const raw = localStorage.getItem(HABIT_ACTIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveHabitActionPref(id, pref) {
  if (!id) return;
  try {
    const map = loadHabitActionPrefs();
    if (!pref) delete map[id];
    else map[id] = pref;
    localStorage.setItem(HABIT_ACTIONS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function resolveHabitAction(h) {
  if (!h) return { mode: 'check', label: '' };
  const prefs = loadHabitActionPrefs();
  const saved = prefs[h.id];
  if (saved && typeof saved === 'object') {
    if (saved.mode === 'timer') {
      const mins = Math.max(1, Math.min(120, Math.round(Number(saved.mins) || 10)));
      return { mode: 'timer', mins, label: `Start ${mins}m timer` };
    }
    if (saved.mode === 'link' && ['water', 'sleep', 'journal', 'library', 'breathe'].includes(saved.target)) {
      const labels = {
        water: 'Open Water glass',
        sleep: 'Open Sleep tracker',
        journal: 'Open Journal',
        library: 'Open Library',
        breathe: 'Open Breathe',
      };
      return { mode: 'link', target: saved.target, label: labels[saved.target] };
    }
    if (saved.mode === 'check') {
      return { mode: 'check', label: '' };
    }
  }

  // Automatic smart defaults preserving existing data & Supabase schema
  if (h.type === 'water') return { mode: 'link', target: 'water', label: 'Open Water glass' };
  if (h.type === 'sleep') return { mode: 'link', target: 'sleep', label: 'Open Sleep tracker' };
  if (h.type === 'journal') return { mode: 'link', target: 'journal', label: 'Open Journal' };

  const nm = String(h.name || '');
  if (/\bread(ing)?\b|\bbooks?\b|\bpages?\b/i.test(nm)) {
    return { mode: 'link', target: 'library', label: 'Open Library' };
  }
  if (/\bmeditat|\bbreath/i.test(nm)) {
    return { mode: 'link', target: 'breathe', label: 'Open Breathe' };
  }
  const minMatch = nm.match(/\b(\d{1,3})\s*(min|mins|minute|minutes|m)\b/i);
  if (minMatch) {
    const mins = Math.max(1, Math.min(120, parseInt(minMatch[1], 10) || 10));
    return { mode: 'timer', mins, label: `Start ${mins}m timer` };
  }
  return { mode: 'check', label: '' };
}

function focusSectionEl(selector) {
  setTimeout(() => {
    const el = document.querySelector(selector);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('section-pulse');
    void el.offsetWidth;
    el.classList.add('section-pulse');
    setTimeout(() => el.classList.remove('section-pulse'), 1400);
  }, 60);
}

function openHabitLink(target, rawId = '') {
  const safeK = date;
  if (target === 'journal') {
    go('Journal', safeK);
    setTimeout(() => $('note')?.focus(), 80);
    return;
  }
  if (target === 'breathe') {
    go('Breathe', safeK);
    return;
  }
  if (target === 'library') {
    const reading = items('Library').find((x) => (Number(x.value) || 0) < (Number(x.target) || 1));
    if (reading) book(reading.id);
    else go('Library', safeK);
    return;
  }
  if (target === 'water') {
    if (view !== 'Today') go('Today', safeK);
    focusSectionEl('#water');
    return;
  }
  if (target === 'sleep') {
    if (view !== 'Today') {
      go('Sleep', safeK);
      return;
    }
    focusSectionEl('.sleep');
    return;
  }
  if (rawId) flip(rawId);
}

function syncHabitEditFields() {
  const modeEl = $('habitActionMode');
  const timerWrap = $('habitTimerWrap');
  const linkWrap = $('habitLinkWrap');
  const m = modeEl ? modeEl.value : 'check';
  if (timerWrap) timerWrap.hidden = m !== 'timer';
  if (linkWrap) linkWrap.hidden = m !== 'link';
}

function habitEdit(rawId = '') {
  const id = rawId ? safeId(rawId) : '';
  const h = id ? db.habits.find((x) => x.id === id) : null;
  const act = h ? resolveHabitAction(h) : { mode: 'check', mins: 15, target: 'water' };
  const curMode = act.mode || 'check';
  const curMins = act.mins || 15;
  const curTarget = act.target || 'water';
  form(
    'Habit',
    field('name', 'Habit name', h?.name || '', 'text', 'required maxlength="45"') +
      `<label>Button behavior
        <select id="habitActionMode" name="actionMode" onchange="syncHabitEditFields()">
          <option value="check" ${curMode === 'check' ? 'selected' : ''}>Quick check-off (no timer icon)</option>
          <option value="timer" ${curMode === 'timer' ? 'selected' : ''}>Focus timer</option>
          <option value="link" ${curMode === 'link' ? 'selected' : ''}>Open linked section</option>
        </select>
      </label>
      <div id="habitTimerWrap" ${curMode !== 'timer' ? 'hidden' : ''}>
        ${field('actionMins', 'Default timer (minutes)', curMins, 'number', 'min="1" max="120"')}
      </div>
      <div id="habitLinkWrap" ${curMode !== 'link' ? 'hidden' : ''}>
        <label>Linked section
          <select name="actionTarget">
            ${[
              ['water', 'Drink water glass'],
              ['sleep', 'Sleep moon-arc tracker'],
              ['journal', 'Journal'],
              ['library', 'Library / Reading'],
              ['breathe', 'Breathe flower'],
            ]
              .map(([val, lbl]) => `<option value="${val}" ${curTarget === val ? 'selected' : ''}>${lbl}</option>`)
              .join('')}
          </select>
        </label>
      </div>
      <small>${h ? 'Renaming applies to your history. Archiving stops tracking from the selected date.' : `Starts on ${esc(date)}.`}</small>`,
    (a) => {
      const cleanName = String(a.name || '').trim().slice(0, 45);
      if (!cleanName) return;
      const mode = ['check', 'timer', 'link'].includes(a.actionMode) ? a.actionMode : 'check';
      const target = ['water', 'sleep', 'journal', 'library', 'breathe'].includes(a.actionTarget) ? a.actionTarget : 'water';
      const syncedType = mode === 'link' && ['water', 'sleep', 'journal'].includes(target) ? target : '';
      let habitObj = h;
      if (habitObj) {
        habitObj.name = cleanName;
        habitObj.type = syncedType;
      } else {
        habitObj = { id: uid(), name: cleanName, start: date, type: syncedType };
        db.habits.push(habitObj);
      }
      if (mode === 'timer') {
        const mins = Math.max(1, Math.min(120, Math.round(Number(a.actionMins) || 10)));
        saveHabitActionPref(habitObj.id, { mode: 'timer', mins });
      } else if (mode === 'link') {
        saveHabitActionPref(habitObj.id, { mode: 'link', target });
      } else {
        saveHabitActionPref(habitObj.id, { mode: 'check' });
      }
    },
    h ? btn('Archive', `archive('${id}')`) : ''
  );
  syncHabitEditFields();
}

function archive(rawId) {
  const id = safeId(rawId);
  if (hab(date).length < 2) {
    showNotice('Cannot archive', 'Keep at least one active habit.');
    return;
  }
  const h = db.habits.find((x) => x.id === id);
  if (!h) return;
  h.end = date;
  closePop();
  commit();
}

function setHabitFilter(f) {
  if (!['all', 'todo', 'done'].includes(f)) return;
  habitFilter = f;
  render();
}

function formatCountdown(secs) {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function renderHabitTimerModal() {
  const h = db.habits.find((x) => x.id === habitTimerId);
  if (!h) return;
  const act = resolveHabitAction(h);
  const defMins = act.mode === 'timer' ? act.mins : 10;
  const presets = [...new Set([5, 10, 15, 25, 30, defMins].filter((m) => m >= 1 && m <= 120))].sort((a, b) => a - b);
  const isDone = done(h, day);
  popup(
    esc(h.name),
    `<p class="dim center" style="margin:0">Focus timer for this habit</p>
     <div class="timer-display" id="habitTimerClock">${formatCountdown(habitTimerSecs)}</div>
     <div class="timer-chips">${presets
       .map(
         (m) =>
           `<button type="button" class="${Math.round(habitTimerSecs / 60) === m && !habitTimerRunning ? 'tc-active' : ''}" onclick="setHabitTimerMins(${m})">${m}m</button>`
       )
       .join('')}</div>
     <div class="row" style="justify-content:center;gap:10px">
       <button type="button" id="habitTimerToggle" class="primary" onclick="toggleHabitTimer()">${navIcon(habitTimerRunning ? 'Pause' : 'Play', 15)} ${habitTimerRunning ? 'Pause' : 'Start'}</button>
       <button type="button" onclick="completeHabitFromTimer('${safeId(h.id)}')">${isDone ? 'Completed' : 'Mark done (+10 XP)'}</button>
     </div>`
  );
  $('modal').oncancel = () => clearHabitTimer();
}

function startHabitTimer(rawId) {
  const id = safeId(rawId);
  const h = db.habits.find((x) => x.id === id);
  if (!h) return;
  const act = resolveHabitAction(h);
  const mins = act.mode === 'timer' ? act.mins : 10;
  clearHabitTimer();
  habitTimerId = id;
  habitTimerSecs = mins * 60;
  habitTimerRunning = false;
  renderHabitTimerModal();
}

function setHabitTimerMins(mins) {
  const m = Math.max(1, Math.min(120, Number(mins) || 10));
  clearHabitTimer();
  habitTimerSecs = m * 60;
  renderHabitTimerModal();
}

function toggleHabitTimer() {
  if (habitTimerRunning) {
    clearHabitTimer();
    const btnEl = $('habitTimerToggle');
    if (btnEl) btnEl.innerHTML = `${navIcon('Play', 15)} Start`;
    return;
  }
  if (habitTimerSecs <= 0) habitTimerSecs = 600;
  habitTimerRunning = true;
  const btnEl = $('habitTimerToggle');
  if (btnEl) btnEl.innerHTML = `${navIcon('Pause', 15)} Pause`;
  habitTimerInterval = setInterval(() => {
    habitTimerSecs = Math.max(0, habitTimerSecs - 1);
    const clock = $('habitTimerClock');
    if (clock) clock.textContent = formatCountdown(habitTimerSecs);
    if (habitTimerSecs <= 0) {
      clearHabitTimer();
      const b = $('habitTimerToggle');
      if (b) b.innerHTML = `${navIcon('Play', 15)} Start`;
      toast('Timer finished — mark your habit done!');
    }
  }, 1000);
}

function completeHabitFromTimer(rawId) {
  const id = safeId(rawId);
  const h = db.habits.find((x) => x.id === id);
  clearHabitTimer();
  closePop();
  if (h && !done(h, day)) flip(id);
}

function flip(rawId, k = date) {
  const id = safeId(rawId);
  const safeK = safeDate(k) ? k : date;
  const d = (db.days[safeK] ??= emptyDay());
  const h = db.habits.find((x) => x.id === id);
  if (!h) return;
  if (h.type === 'journal') {
    go('Journal', safeK);
    $('note')?.focus();
    return;
  }
  const wasDone = done(h, d);
  if (h.type === 'water') d.water = wasDone ? Math.max(0, db.water - 1) : db.water;
  else if (h.type === 'sleep') d.sleep = wasDone ? null : db.sleep;
  else d.done[id] = !d.done[id];
  const nowDone = done(h, d);
  previous = nowDone ? id : null;
  if (!wasDone && nowDone) {
    xpPopHabitId = id;
    if (xpPopTimer) clearTimeout(xpPopTimer);
    xpPopTimer = setTimeout(() => {
      xpPopHabitId = '';
    }, 1150);
  } else {
    xpPopHabitId = '';
  }
  commit();
  if (!wasDone && nowDone) {
    const xpBadge = $('heroXp')?.parentElement;
    if (xpBadge) {
      xpBadge.classList.remove('xp-bump');
      void xpBadge.offsetWidth;
      xpBadge.classList.add('xp-bump');
    }
  }
  if (previous && num(safeK) === hab(safeK).length) toast('All habits complete for today!');
}

function habits() {
  const all = hab(date);
  const doneItems = all.filter((h) => done(h, day));
  const todoItems = all.filter((h) => !done(h, day));
  const list = habitFilter === 'todo' ? todoItems : habitFilter === 'done' ? doneItems : all;

  const statusText = (h, isDone, act) => {
    if (h.type === 'water') return `${day.water} / ${db.water} glasses`;
    if (h.type === 'sleep') return day.sleep != null ? `${day.sleep} h sleep` : 'Not logged';
    if (h.type === 'journal') return isDone ? 'Written' : 'Open journal';
    if (isDone) return 'Done';
    if (act.mode === 'link' && act.target === 'library') {
      const reading = items('Library').find((x) => (Number(x.value) || 0) < (Number(x.target) || 1));
      return reading ? `Page ${reading.value} of ${reading.target}` : 'Open library';
    }
    if (act.mode === 'link' && act.target === 'breathe') return 'Open breathe';
    if (act.mode === 'timer') return `${act.mins} min focus`;
    return 'Not yet';
  };

  const openArrowSvg = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>`;

  const bodyHtml = list.length
    ? `<div class="habitgrid">${list
        .map((h) => {
          const i = all.indexOf(h);
          const isDone = done(h, day);
          const s = streak(h);
          const safeHid = safeId(h.id);
          const act = resolveHabitAction(h);
          const pop = xpPopHabitId === h.id && isDone ? '<span class="xp-pop">+10 XP</span>' : '';
          const actionBtn =
            act.mode === 'timer'
              ? `<button type="button" class="habit-mini-btn" onclick="event.stopPropagation();startHabitTimer('${safeHid}')" title="${esc(act.label)}" aria-label="${esc(act.label)} for ${esc(h.name)}">${navIcon('Play', 12)}</button>`
              : act.mode === 'link'
                ? `<button type="button" class="habit-mini-btn" onclick="event.stopPropagation();openHabitLink('${act.target}','${safeHid}')" title="${esc(act.label)}" aria-label="${esc(act.label)} for ${esc(h.name)}">${openArrowSvg}</button>`
                : '';
          return `<div class="habit-card ${isDone ? 'on' : ''}" style="--tone:${colors[i % colors.length]}" role="button" tabindex="0" aria-pressed="${isDone}" onclick="flip('${safeHid}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();flip('${safeHid}')}">
            ${pop}
            <div class="habit-card-top">
              <div class="habit-meta-left">
                <span class="habit-check" aria-hidden="true">${isDone ? navIcon('Check', 15) : ''}</span>
                <span class="habit-streak">${navIcon('Flame', 12)}<span>${s}d</span></span>
              </div>
              <div class="habit-card-actions">
                ${actionBtn}
                <button type="button" class="habit-mini-btn" onclick="event.stopPropagation();habitEdit('${safeHid}')" title="Edit habit" aria-label="Edit ${esc(h.name)}">${navIcon('More', 14)}</button>
              </div>
            </div>
            <div class="habit-card-body">
              <span class="habit-title">${esc(h.name)}</span>
              <span class="habit-status">${esc(statusText(h, isDone, act))}</span>
            </div>
            <span class="token" aria-hidden="true">${icons[db.scene]}</span>
          </div>`;
        })
        .join('')}</div>`
    : `<div class="habit-empty">
        <strong>${habitFilter === 'todo' ? 'All habits complete' : habitFilter === 'done' ? 'Nothing checked off yet' : 'No habits yet'}</strong>
        <p style="margin:0 0 12px">${habitFilter === 'todo' ? 'Nice rhythm today—every active habit is done.' : habitFilter === 'done' ? 'Tap any habit card to mark it done and earn +10 XP.' : 'Create your first daily habit to light up your scene.'}</p>
        ${habitFilter === 'all' ? btn('＋ Add habit', 'habitEdit()', 'primary mini') : btn('Show all habits', "setHabitFilter('all')", 'mini')}
      </div>`;

  return `<article class="wide">
    ${title(db.scene === 2 ? 'Habit garden' : 'Habits', `<div class="flex">${link('Weekly tracker', 'Habits')}</div>`)}
    <div class="habit-toolbar">
      <div class="habit-filters" role="tablist" aria-label="Filter habits">
        <button type="button" role="tab" aria-selected="${habitFilter === 'all'}" class="${habitFilter === 'all' ? 'hf-active' : ''}" onclick="setHabitFilter('all')">All <span class="hf-count">${all.length}</span></button>
        <button type="button" role="tab" aria-selected="${habitFilter === 'todo'}" class="${habitFilter === 'todo' ? 'hf-active' : ''}" onclick="setHabitFilter('todo')">To do <span class="hf-count">${todoItems.length}</span></button>
        <button type="button" role="tab" aria-selected="${habitFilter === 'done'}" class="${habitFilter === 'done' ? 'hf-active' : ''}" onclick="setHabitFilter('done')">Done <span class="hf-count">${doneItems.length}</span></button>
      </div>
      <button type="button" class="habit-add-btn" onclick="habitEdit()" title="New habit" aria-label="Add new habit">${navIcon('Plus', 18)}</button>
    </div>
    ${bodyHtml}
  </article>`;
}

function duck() {
  return `<svg width="48" height="46" viewBox="0 0 50 46"><ellipse cx="24" cy="33" rx="21" ry="11" fill="#ffca51"/><ellipse cx="19" cy="34" rx="11" ry="6" fill="#f4a53b"/><circle cx="31" cy="19" r="13" fill="#ffdb64"/><ellipse cx="43" cy="23" rx="6" ry="3" fill="#ef8543"/><circle cx="35" cy="18" r="2" fill="#373043"/><circle cx="29" cy="22" r="3" fill="#f3ac69"/><path d="M17 14 Q24 -4 41 11Z" fill="#58aed9"/><rect x="16" y="10" width="27" height="5" rx="3" fill="#82d6f3"/><circle cx="26" cy="4" r="3" fill="white"/></svg>`;
}

function water() {
  const pctFill = Math.min(100, Math.max(0, (day.water / Math.max(1, db.water)) * 100));
  const fillH = (pctFill / 100) * 112;
  const fillY = 148 - fillH;
  const iceY = Math.max(46, Math.min(126, fillY + 4));
  const showIce = day.water > 0;
  const dotCount = Math.min(db.water, 12);

  return `<article id="water">
    ${title('Drink water', `<small id="wc" class="num">${day.water} of ${db.water} glasses</small>`)}
    <div class="water-stage ${waterPouring ? 'pouring' : ''}" id="waterStage">
      <svg class="water-svg" viewBox="0 0 190 176" aria-hidden="true">
        <defs>
          <clipPath id="glassClip">
            <path d="M44 36 L146 36 L134 148 Q133 156 125 156 L65 156 Q57 156 56 148 Z"/>
          </clipPath>
          <linearGradient id="waterGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#86c9f9" stop-opacity=".86"/>
            <stop offset="100%" stop-color="#2f7fd1" stop-opacity=".92"/>
          </linearGradient>
          <linearGradient id="streamGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#a7d8fc" stop-opacity=".95"/>
            <stop offset="100%" stop-color="#4e9ce6" stop-opacity=".85"/>
          </linearGradient>
        </defs>
        <!-- Animated pouring stream -->
        <g class="pour-stream" style="transform-origin:112px 0">
          <path d="M108 0 Q106 ${Math.max(44, fillY)} 109 ${Math.max(46, fillY + 6)} L117 ${Math.max(46, fillY + 6)} Q115 ${Math.max(44, fillY)} 114 0 Z" fill="url(#streamGrad)"/>
        </g>
        <!-- Glass back interior -->
        <path d="M44 36 L146 36 L134 148 Q133 156 125 156 L65 156 Q57 156 56 148 Z" fill="rgba(164,210,248,.14)"/>
        <!-- Clipped water + ice + bubbles -->
        <g clip-path="url(#glassClip)">
          <rect class="water-level" x="40" y="${fillY}" width="110" height="${fillH + 16}" fill="url(#waterGrad)"/>
          <ellipse class="water-level" cx="95" cy="${fillY}" rx="48" ry="4" fill="rgba(220,242,255,.55)" style="opacity:${showIce ? 1 : 0}"/>
          ${
            showIce
              ? `<g class="ice-cube"><rect x="64" y="${iceY}" width="18" height="16" rx="4" transform="rotate(-10 73 ${iceY + 8})" fill="rgba(255,255,255,.58)" stroke="rgba(255,255,255,.8)" stroke-width="1"/></g>
                 <g class="ice-cube ic2"><rect x="88" y="${iceY + 4}" width="19" height="16" rx="4" transform="rotate(8 97 ${iceY + 12})" fill="rgba(255,255,255,.52)" stroke="rgba(255,255,255,.78)" stroke-width="1"/></g>
                 <g class="ice-cube ic3"><rect x="111" y="${iceY + 1}" width="15" height="14" rx="4" transform="rotate(14 118 ${iceY + 8})" fill="rgba(255,255,255,.48)" stroke="rgba(255,255,255,.72)" stroke-width="1"/></g>
                 <circle class="bubble-dot" cx="76" cy="${Math.min(144, fillY + 38)}" r="2.2" fill="rgba(255,255,255,.68)"/>
                 <circle class="bubble-dot b2" cx="104" cy="${Math.min(146, fillY + 50)}" r="1.8" fill="rgba(255,255,255,.62)"/>
                 <circle class="bubble-dot b3" cx="90" cy="${Math.min(142, fillY + 28)}" r="2.5" fill="rgba(255,255,255,.55)"/>`
              : ''
          }
        </g>
        <!-- Measurement ticks -->
        <g stroke="currentColor" opacity=".32" stroke-width="1.3" stroke-linecap="round">
          <line x1="126" y1="58" x2="135" y2="58"/>
          <line x1="124" y1="78" x2="133" y2="78"/>
          <line x1="122" y1="98" x2="131" y2="98"/>
          <line x1="120" y1="118" x2="129" y2="118"/>
          <line x1="118" y1="138" x2="127" y2="138"/>
        </g>
        <!-- Rim & specular highlight -->
        <path d="M44 36 L146 36 L134 148 Q133 156 125 156 L65 156 Q57 156 56 148 Z" fill="none" stroke="color-mix(in srgb,currentColor 34%,transparent)" stroke-width="2.4" stroke-linejoin="round"/>
        <ellipse cx="95" cy="36" rx="51" ry="6" fill="rgba(255,255,255,.12)" stroke="color-mix(in srgb,currentColor 30%,transparent)" stroke-width="1.8"/>
        <path d="M56 50 L64 140" stroke="rgba(255,255,255,.52)" stroke-width="3" stroke-linecap="round"/>
      </svg>
    </div>
    <div>
      <div class="water-actions">
        <button type="button" class="water-minus" onclick="drink(-1)" aria-label="Remove one glass">−</button>
        <button type="button" class="water-pour-btn" onclick="drink(1)">${navIcon('Plus', 16)} Pour a glass</button>
      </div>
      <div class="water-dots" aria-hidden="true">${seq(dotCount).map((i) => `<span class="water-dot ${i < day.water ? 'wd-on' : ''}"></span>`).join('')}</div>
    </div>
  </article>`;
}

function drink(n) {
  const old = day.water;
  day.water = Math.min(99, Math.max(0, old + n));
  if (n > 0) {
    waterPouring = true;
    if (waterPourTimer) clearTimeout(waterPourTimer);
    waterPourTimer = setTimeout(() => {
      waterPouring = false;
      $('waterStage')?.classList.remove('pouring');
    }, 900);
  }
  commit();
  if (day.water === db.water && n > 0) toast('Water goal reached!');
}

function chart(fn, k = date) {
  return `<div class="chart">${week(k)
    .map((a) => {
      const [v, t] = fn(a);
      return `<div>${esc(t)}<i style="height:${Math.max(4, Math.min(100, v) * 0.56)}px"></i>${esc(fmt(a, { weekday: 'short' }).slice(0, 1))}</div>`;
    })
    .join('')}</div>`;
}

function sleep() {
  return `<article class="sleep">
    ${title('Sleep', '<span id="restLabel" class="sleep-badge"></span>')}
    <svg id="arc" viewBox="0 -8 240 140">
      <defs>
        <linearGradient id="sleepArcGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#c3b4ff"/>
          <stop offset="100%" stop-color="#f7d6ff"/>
        </linearGradient>
      </defs>
      <circle cx="38" cy="24" r="1.4" fill="#fff" opacity=".6"/><circle cx="198" cy="28" r="1.6" fill="#fff" opacity=".7"/>
      <circle cx="78" cy="18" r="1" fill="#fff" opacity=".5"/><circle cx="164" cy="20" r="1.2" fill="#fff" opacity=".55"/>
      <path d="M26 112 A94 94 0 0 1 214 112" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="8" stroke-linecap="round"/>
      <path id="trail" d="M26 112 A94 94 0 0 1 214 112" fill="none" stroke="url(#sleepArcGrad)" stroke-width="8" stroke-linecap="round" pathLength="100"/>
      <path class="sleep-arc-hit" d="M26 112 A94 94 0 0 1 214 112" fill="none" stroke="transparent" stroke-width="22" stroke-linecap="round"/>
      <g id="moon">
        <circle r="19" fill="rgba(227,214,255,.22)"/>
        <circle r="13" fill="#fff7d6"/>
        <circle r="10.5" cx="4" cy="-3" fill="#2c275e"/>
      </g>
      <text id="hours" x="120" y="88" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-size="34" fill="#fff"></text>
      <text x="120" y="109" text-anchor="middle" font-size="11.5" fill="rgba(255,255,255,.76)">Drag the moon</text>
    </svg>
    <input aria-label="Sleep duration" type="range" id="slider" min="0" max="12" step=".25" oninput="rest(+value)" onchange="commit()">
    <div id="restChart"></div>
  </article>`;
}

function rest(x) {
  day.sleep = x;
  save();
  const v = x ?? 6;
  const hrsEl = $('hours');
  if (hrsEl) hrsEl.textContent = x === null ? '–' : `${v}h`;
  const lblEl = $('restLabel');
  if (lblEl) {
    lblEl.textContent =
      x === null
        ? `Goal ${db.sleep}h`
        : x >= db.sleep
          ? 'Well rested'
          : `${(db.sleep - x).toFixed(x % 1 ? 1 : 0)}h to goal`;
  }
  const sl = $('slider');
  if (sl) sl.value = v;
  const tr = $('trail');
  if (tr) tr.setAttribute('stroke-dasharray', `${((x || 0) / 12) * 100} 100`);
  const mn = $('moon');
  if (mn) {
    mn.setAttribute(
      'transform',
      `translate(${120 - 94 * Math.cos((v * Math.PI) / 12)} ${112 - 94 * Math.sin((v * Math.PI) / 12)})`
    );
  }
  const rc = $('restChart');
  if (rc) rc.innerHTML = chart((k) => [pct(read(k).sleep, 12), read(k).sleep ?? '–']);
}

function sleepControl() {
  rest(day.sleep);
  const a = $('arc');
  if (!a) return;
  let dragging = false;

  const toSvgPt = (e) => {
    const ctm = a.getScreenCTM?.();
    if (ctm) {
      const pt = a.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      return pt.matrixTransform(ctm.inverse());
    }
    const b = a.getBoundingClientRect();
    return {
      x: ((e.clientX - b.left) / (b.width || 1)) * 240,
      y: ((e.clientY - b.top) / (b.height || 1)) * 140 - 8,
    };
  };

  const drag = (e) => {
    const pt = toSvgPt(e);
    const h = Math.round((48 * Math.atan2(Math.max(0, 112 - pt.y), 120 - pt.x)) / Math.PI) / 4;
    rest(Math.max(0, Math.min(12, h)));
  };

  a.onpointerdown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!e.target?.closest?.('#moon, .sleep-arc-hit')) return;
    const pt = toSvgPt(e);
    if (pt.x < 0 || pt.x > 240 || pt.y < -8 || pt.y > 132) return;
    e.preventDefault();
    dragging = true;
    a.setPointerCapture(e.pointerId);
    drag(e);
  };
  a.onpointermove = (e) => {
    if (dragging && a.hasPointerCapture(e.pointerId)) drag(e);
  };
  a.onpointerup = (e) => {
    if (!dragging) return;
    if (a.hasPointerCapture(e.pointerId)) a.releasePointerCapture(e.pointerId);
  };
  a.onpointercancel = (e) => {
    if (!dragging) return;
    if (a.hasPointerCapture(e.pointerId)) a.releasePointerCapture(e.pointerId);
  };
  a.onlostpointercapture = () => {
    if (!dragging) return;
    dragging = false;
    commit();
  };
}

function journal() {
  return `<article class="wide">${title('Daily journal', btn('Print / Save PDF', 'printNote()', 'mini'))}
    <textarea rows="4" aria-label="Journal" placeholder="One honest line about today…" id="note" oninput="updateJournalNote(value)" onchange="refreshNote()">${esc(day.note)}</textarea>
    ${area('memory', 'A moment to remember', day.memory, 2).replace('<textarea', '<textarea oninput="setDayField(\'memory\',value)"')}
    <div class="row">${btn('Save journal', 'saveJournalClick()', 'primary')}${btn('History', 'historyList()')}</div></article>`;
}

function updateJournalNote(value) {
  day.note = value;
  save();
  const xpEl = $('heroXp');
  if (xpEl) xpEl.textContent = `${xp(date)} XP`;
  const stEl = $('heroStreak');
  if (stEl) stEl.textContent = `${streakDays()} d`;
}

function saveJournalClick() {
  commit();
  toast(failed ? 'Temporary only' : formatSyncLabel(syncState));
}

function refreshNote() {
  const a = document.querySelector('.habitgrid');
  if (a) {
    a.parentElement.outerHTML = habits();
    if ($('art')) {
      $('art').parentElement.outerHTML = hero();
      startArt();
    }
  }
}

function historyList() {
  const html =
    Object.keys(db.days)
      .sort()
      .reverse()
      .filter((k) => safeDate(k) && (read(k).note || read(k).memory))
      .map((k) => `<p>${btn(esc(k), `go('Journal','${k}')`)} ${esc((read(k).note || read(k).memory).slice(0, 80))}</p>`)
      .join('') || 'No entries yet';
  popup('Journal history', html);
}

function printNote() {
  const el = document.createElement('div');
  el.style.whiteSpace = 'pre-wrap';
  el.textContent = `${fmt(date)} · ${date.slice(0, 4)}\n\n${day.note}\n\n${day.memory || ''}\n\n${day.grateful || ''}`;
  document.body.append(el);
  document.querySelector('main').hidden = true;
  $('side').style.display = 'none';
  window.print();
  el.remove();
  document.querySelector('main').hidden = false;
  $('side').style.display = '';
}

function energyMeta(v) {
  if (v < 30) return { label: 'Low', tier: 'low', icon: 'Moon', color: '#8e95d8' };
  if (v < 65) return { label: 'Steady', tier: 'steady', icon: 'Sun', color: '#efb84b' };
  return { label: 'Energized', tier: 'high', icon: 'Flame', color: '#f27f44' };
}

function energyLabel(v) {
  return energyMeta(v).label;
}

function pulseClass(el, cls) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

function updateEnergy(v) {
  const n = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  const meta = energyMeta(n);
  day.energy = n;
  save();

  const card = $('moodCard');
  const prevTier = card ? card.dataset.energyTier : '';
  if (card) {
    card.dataset.energyTier = meta.tier;
    card.style.setProperty('--energy', String(n));
    card.style.setProperty('--energy-pct', `${n}%`);
    card.style.setProperty('--energy-color', meta.color);
  }

  const lbl = $('energyLbl');
  if (lbl) lbl.textContent = `${meta.label} · ${n}%`;

  const spark = $('energySpark');
  if (spark && prevTier !== meta.tier) {
    spark.innerHTML = navIcon(meta.icon, 13);
    pulseClass(spark, 'energy-pop');
    const activeMood = card ? card.querySelector('.mood-btn.mood-active') : null;
    pulseClass(activeMood, 'mood-spark');
  }
}

function updateGoodThing(idx, val) {
  const lines = String(day.grateful || '').split('\n');
  while (lines.length < 3) lines.push('');
  lines[idx] = String(val ?? '').replace(/\r?\n/g, ' ');
  day.grateful = lines.slice(0, 3).join('\n').trimEnd();
  save();
}

function mood() {
  const moodNames = ['Rough', 'Low', 'Okay', 'Good', 'Great'];
  const moodSub = day.mood != null ? `Feeling ${moodNames[day.mood].toLowerCase()}` : 'Pick a mood & energy';
  const eVal = Math.max(0, Math.min(100, Math.round(Number(day.energy ?? 60))));
  const meta = energyMeta(eVal);
  const gLines = String(day.grateful || '').split('\n');
  const moodTones = ['#b8b3c7', '#b7a4e6', '#e6cf93', '#f4c66a', '#f79f3f'];
  return `<article id="moodCard" class="mood-card" data-energy-tier="${meta.tier}" style="--energy:${eVal};--energy-pct:${eVal}%;--energy-color:${meta.color}">
    ${title('How do you feel?', `<small>${esc(moodSub)}</small>`)}
    <div class="mood-row" role="radiogroup" aria-label="Mood">${moodNames
      .map(
        (s, i) =>
          `<button type="button" role="radio" data-mood="${i}" style="--mood-tone:${moodTones[i]}" aria-checked="${day.mood === i}" class="mood-btn ${day.mood === i ? 'mood-active' : ''}" onclick="setMood(${i})"><span class="mood-face-wrap">${moodFaceSvg(i)}</span><span>${esc(s)}</span></button>`
      )
      .join('')}</div>
    <div class="energy-box">
      <div class="energy-head">
        <span class="energy-title"><span id="energySpark" class="energy-spark" aria-hidden="true">${navIcon(meta.icon, 13)}</span><span class="dim">How's your energy?</span></span>
        <strong id="energyLbl">${meta.label} · ${eVal}%</strong>
      </div>
      <input class="energy-slider" aria-label="Energy level" type="range" min="0" max="100" value="${eVal}" oninput="updateEnergy(+value)">
      <div class="energy-scale" aria-hidden="true"><span>Low</span><span>Steady</span><span>Energized</span></div>
    </div>
    <small style="font-weight:600">Three good things</small>
    <div class="good-things">${[0, 1, 2]
      .map(
        (i) =>
          `<div class="good-row"><span class="good-num">${i + 1}</span><input type="text" placeholder="${['Morning light', 'A small win', 'Something kind'][i]}" value="${esc(gLines[i] || '')}" oninput="updateGoodThing(${i},value)" maxlength="120" aria-label="Good thing ${i + 1}"></div>`
      )
      .join('')}</div>
  </article>`;
}

function triggerMoodBurst(btnEl, moodIndex) {
  if (!btnEl) return;
  const wrap = btnEl.querySelector('.mood-face-wrap') || btnEl;
  wrap.querySelectorAll('.mood-burst').forEach((el) => el.remove());

  const count = moodIndex === 4 ? 10 : moodIndex === 3 ? 7 : moodIndex === 2 ? 4 : 0;
  const burst = document.createElement('span');
  burst.className = 'mood-burst';
  burst.setAttribute('aria-hidden', 'true');

  const ring = document.createElement('i');
  ring.className = 'mood-ring';
  burst.appendChild(ring);

  for (let k = 0; k < count; k++) {
    const dot = document.createElement('i');
    dot.className = `mood-particle ${k % 2 === 0 && moodIndex >= 3 ? 'is-star' : ''}`;
    const angle = (360 / count) * k - 90;
    const dist = moodIndex === 4 ? 26 + (k % 2) * 5 : moodIndex === 3 ? 22 + (k % 2) * 4 : 19;
    dot.style.setProperty('--ang', `${angle}deg`);
    dot.style.setProperty('--dist', `${dist}px`);
    dot.style.setProperty('--delay', `${(k % 3) * 75}ms`);
    burst.appendChild(dot);
  }

  wrap.appendChild(burst);
  pulseClass(btnEl, 'mood-spark');
  setTimeout(() => burst.remove(), 1650);
}

function setMood(i) {
  day.mood = i;
  commit();
  const activeMood = $('moodCard')?.querySelector(`.mood-btn[data-mood="${i}"]`);
  triggerMoodBurst(activeMood, i);
}

function balance() {
  const arr = [
    ['Tasks', pct(complete(tasks(date)), tasks(date).length)],
    ['Habits', pct(num(date), hab(date).length)],
    ['Self care', pct(day.care.length, items('Self care').length)],
  ];
  const n = Math.round(arr.reduce((a, b) => a + b[1], 0) / 3);
  return `<article>${title('Life balance')}<div class="flex"><svg width="135" viewBox="0 0 140 140">${arr
    .map(
      ([, p], i) =>
        `<circle cx="70" cy="70" r="${62 - i * 11}" stroke-width="8" fill="none" stroke="${colors[i]}" opacity=".15"/><circle cx="70" cy="70" r="${62 - i * 11}" stroke-width="8" fill="none" stroke="${colors[i]}" pathLength="100" stroke-dasharray="${p} 100" transform="rotate(-90 70 70)"/>`
    )
    .join('')}<text x="70" y="77" text-anchor="middle" fill="currentColor" font-size="20">${n}%</text></svg><div class="grow">${arr
    .map(([l, p], i) => `<p><span style="color:${colors[i]}">●</span> ${l} · ${p}%</p>`)
    .join('')}</div></div></article>`;
}

function shelf() {
  const a = items('Library');
  const reading = a.filter((x) => (Number(x.value) || 0) < (Number(x.target) || 1));
  const finished = a.filter((x) => (Number(x.value) || 0) >= (Number(x.target) || 1));
  const thisYear = today().slice(0, 4);
  const finishedThisYear = finished.filter((x) => !x.date || String(x.date).startsWith(thisYear)).length;
  const subLabel = finished.length
    ? `${finishedThisYear || finished.length} finished this year`
    : `${reading.length} currently reading`;

  const expandBtn =
    view !== 'Library'
      ? `<button type="button" class="shelf-ico-btn" onclick="go('Library')" title="Open Library" aria-label="Open Library"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg></button>`
      : '';

  const readingHtml = reading.length
    ? reading
        .map((x) => {
          const pal = bookCoverPalette(x.id || x.name);
          const cur = Math.max(0, Math.min(Number(x.value) || 0, Number(x.target) || 1));
          const tot = Math.max(1, Number(x.target) || 1);
          const p = pct(cur, tot);
          return `<button type="button" class="book-cover" style="--bk-bg:${pal.bg};--bk-bg2:${pal.bg2};--bk-ink:${pal.ink};--bk-acc:${pal.wave1}" title="${esc(x.name)}${x.tag ? ` — ${esc(x.tag)}` : ''}" onclick="book('${safeId(x.id)}')">
            <div class="book-cover-art">${bookCoverArtSvg(pal)}</div>
            <div class="book-cover-copy">
              <strong class="book-cover-title">${esc(x.name)}</strong>
              ${x.tag ? `<span class="book-cover-author">${esc(x.tag)}</span>` : ''}
            </div>
            <div class="book-cover-foot">
              <span class="book-cover-page num">Page ${cur} of ${tot}</span>
              <div class="book-cover-bar"><i style="width:${p}%"></i></div>
            </div>
          </button>`;
        })
        .join('')
    : `<button type="button" class="book-empty-slot" onclick="edit('Library')">${navIcon('Plus', 16)}<span>Add a book you’re reading</span></button>`;

  const finishedHtml = finished
    .map((x, idx) => {
      const pal = bookCoverPalette(x.id || x.name || idx);
      const h = 104 + ((idx * 11 + x.name.length * 3) % 18);
      return `<button type="button" class="book-spine" style="--sp-bg:${pal.spine};--sp-band:${pal.band};height:${h}px" title="${esc(x.name)}${x.tag ? ` — ${esc(x.tag)}` : ''}" onclick="book('${safeId(x.id)}')">
        <span class="spine-band top" aria-hidden="true"></span>
        <span class="spine-title">${esc(x.name)}</span>
        <span class="spine-band bot" aria-hidden="true"></span>
      </button>`;
    })
    .join('');

  return `<article class="shelf wide">
    <div class="shelf-head">
      <div class="shelf-title-group">
        <h3>Library</h3>
        <span class="shelf-sub">${esc(subLabel)}</span>
      </div>
      <div class="shelf-actions">
        <button type="button" class="shelf-ico-btn" onclick="edit('Library')" title="Add book" aria-label="Add book">${navIcon('Plus', 16)}</button>
        ${expandBtn}
      </div>
    </div>

    <div class="shelf-tier">
      <div class="shelf-row shelf-row-reading">
        <div class="shelf-books-wrap">${readingHtml}</div>
        <div class="shelf-vignette-top" aria-hidden="true">${shelfPlantSvg()}</div>
      </div>
      <div class="shelf-plank" aria-hidden="true"></div>
    </div>

    <div class="shelf-tier shelf-tier-bottom">
      <div class="shelf-row shelf-row-finished">
        <div class="shelf-spines-wrap">${finishedHtml || '<span class="shelf-empty-hint">Finished books will rest here</span>'}</div>
        <div class="shelf-vignette" aria-hidden="true">${shelfFrameSvg()}${shelfCatSvg()}</div>
      </div>
      <div class="shelf-plank" aria-hidden="true"></div>
    </div>
  </article>`;
}

function book(rawId) {
  const id = safeId(rawId);
  const x = id ? byId(id) : null;
  if (!x) return;
  bookId = id;
  const pal = bookCoverPalette(x.id || x.name);
  const tot = Math.max(1, Number(x.target) || 1);
  const cur = Math.max(0, Math.min(Number(x.value) || 0, tot));
  const isDone = cur >= tot;

  const m = $('modal');
  m.className = 'big book-dialog';
  m.style.setProperty('--book-rim', pal.bg);
  m.style.setProperty('--book-acc', pal.accent || pal.bg);
  m.innerHTML = `
    <button type="button" class="book-close-btn" onclick="closePop()" aria-label="Close">✕</button>
    <div class="book-spread">
      <div class="book-page book-page-left">
        <div class="book-left-top">
          ${openBookMiniSvg(pal.bg)}
          <div class="book-meta-badge">
            <strong>From your library</strong>
            <span id="bookPct" class="num">${pct(cur, tot)}% read</span>
          </div>
        </div>
        <label class="book-notes-wrap" for="bookNotesInput">
          <span class="book-notes-prompt">What stayed with you?</span>
          <textarea id="bookNotesInput" placeholder="A line, a thought, a quote to send to it…" oninput="updateBookNote(value)">${esc(x.note || '')}</textarea>
        </label>
        <div class="book-left-foot">
          <button type="button" class="book-link-btn" onclick="edit('Library','${id}')">Edit book details</button>
        </div>
      </div>

      <div class="book-page book-page-right">
        <div class="book-right-head">
          <h2>${esc(x.name)}</h2>
          ${x.tag ? `<p class="book-author">${esc(x.tag)}</p>` : ''}
        </div>
        <div class="book-counter">
          <strong id="bpNum" class="num">${cur}</strong>
          <span class="num">of ${tot} pages</span>
        </div>
        <input id="br" class="book-slider" aria-label="Pages read" type="range" min="0" max="${tot}" value="${cur}" oninput="readPage(+value)">
        <div class="book-quick-btns">
          ${[5, 10, 20].map((n) => `<button type="button" onclick="readPage(+$('br').value+${n})">+${n}</button>`).join('')}
        </div>
        <p id="finish" class="book-pace"></p>
        <div class="book-right-actions">
          <button type="button" id="bookFinishBtn" class="book-primary-btn" onclick="${isDone ? `readPage(0)` : 'finishCurrentBook()'}">${isDone ? 'Read again' : 'Mark as finished'}</button>
        </div>
      </div>
    </div>`;
  if (!m.open) m.showModal();
  readPage(cur);
}

function updateBookNote(value) {
  const x = byId(bookId);
  if (!x) return;
  x.note = value;
  save();
}

function finishCurrentBook() {
  const br = $('br');
  if (br) readPage(+br.max);
  toast('Marked as finished');
  closePop();
}

function readPage(n) {
  const x = byId(bookId);
  if (!x) return;
  const tot = Math.max(1, Number(x.target) || 1);
  x.value = Math.max(0, Math.min(Math.round(Number(n) || 0), tot));
  const p = pct(x.value, tot);
  const br = $('br');
  if (br) {
    br.value = x.value;
    br.style.setProperty('--bk-pct', `${p}%`);
  }
  const numEl = $('bpNum');
  if (numEl) numEl.textContent = String(x.value);
  const pctEl = $('bookPct');
  if (pctEl) pctEl.textContent = `${p}% read`;
  const finEl = $('finish');
  if (finEl) {
    if (x.value >= tot) {
      finEl.textContent = 'Finished! Resting safely on your lower shelf.';
    } else {
      const rate = Math.max(1, Number(x.rate) || 20);
      const remaining = tot - x.value;
      const days = Math.max(0, Math.ceil(remaining / rate) - 1);
      const eta = fmt(add(today(), days), { month: 'long', day: 'numeric' });
      finEl.textContent = `${remaining} pages to go. At ${rate} a day, you finish ${eta}.`;
    }
  }
  const finishBtn = $('bookFinishBtn');
  if (finishBtn) {
    if (x.value >= tot) {
      finishBtn.textContent = 'Read again';
      finishBtn.setAttribute('onclick', 'readPage(0)');
    } else {
      finishBtn.textContent = 'Mark as finished';
      finishBtn.setAttribute('onclick', 'finishCurrentBook()');
    }
  }
  save();
  const s = document.querySelector('.shelf');
  if (s) s.outerHTML = shelf();
}

function orchard() {
  const n = total();
  const lvl = 1 + Math.floor(n / 240);
  const stageName = lvl <= 2 ? 'Seedling' : lvl <= 4 ? 'Young Bud' : lvl <= 7 ? 'Leafy Tree' : 'Blossom';
  const nextStage = lvl <= 2 ? 'Young Bud' : lvl <= 4 ? 'Leafy Tree' : lvl <= 7 ? 'Blossom' : 'Full Bloom';
  const inLevel = n % 240;
  const toNext = 240 - inLevel;
  const todayXp = xp(date);
  return `<article>
    ${title(stageName, `<small class="num">Level ${lvl} · ${toNext} XP to ${nextStage}</small>`)}
    <div class="tree-stage">${orchardTreeSvg(lvl)}</div>
    ${bar(inLevel / 2.4)}
    <div class="tree-meta"><span>${inLevel} of 240 XP</span><span>+${todayXp} earned today</span></div>
    ${field('affirm', 'My affirmation', day.affirm || 'Small steps count, even on quiet days.').replace('<input', '<input oninput="setDayField(\'affirm\',value)"')}
  </article>`;
}

function setBreathMins(m) {
  const mins = [1, 3, 5, 10].includes(Number(m)) ? Number(m) : 1;
  breathMins = mins;
  breathEnd = 0;
  render();
}

function breathe() {
  const presets = [1, 3, 5, 10];
  return `<article class="breathe-card">
    <div class="title" style="width:100%;margin-bottom:0"><h2>Breathe</h2><small class="num">${breathMins}:00</small></div>
    <div class="petal-stage">
      <div class="petal-ring ${breathEnd ? 'blooming' : ''}" id="petalRing">
        <span class="petal"></span><span class="petal"></span><span class="petal"></span>
        <span class="petal"></span><span class="petal"></span><span class="petal"></span>
      </div>
      <div class="petal-core">
        <strong id="orbPhase">${breathEnd ? 'Breathe in' : 'Ready'}</strong>
        <span id="orbClock">${breathMins}:00</span>
      </div>
    </div>
    <div class="breathe-chips" role="tablist" aria-label="Breathing duration">${presets
      .map(
        (m) =>
          `<button type="button" class="${breathMins === m ? 'bc-active' : ''}" onclick="setBreathMins(${m})">${m} min</button>`
      )
      .join('')}</div>
    <button type="button" id="breather" class="primary" style="min-width:140px" onclick="startBreath()">${breathEnd ? 'Stop' : 'Start'}</button>
  </article>`;
}

function startBreath() {
  breathEnd = breathEnd ? 0 : Date.now() + breathMins * 60000;
  tick();
}

function tick() {
  const s = Math.ceil((breathEnd - Date.now()) / 1000);
  if (breathEnd && s <= 0) {
    breathEnd = 0;
    if (day) {
      day.breaths = (day.breaths || 0) + breathMins;
      save();
    }
    toast(`Breathing complete · +${breathMins * 5} XP`);
    render();
    return;
  }
  const ring = $('petalRing');
  const phaseEl = $('orbPhase');
  const clockEl = $('orbClock');
  const b = $('breather');
  if (ring && phaseEl && clockEl) {
    ring.classList.toggle('blooming', Boolean(breathEnd));
    if (breathEnd) {
      const elapsed = breathMins * 60 - s;
      const cycle = ((elapsed % 10) + 10) % 10;
      phaseEl.textContent = cycle < 4 ? 'Breathe in' : cycle < 6 ? 'Hold' : 'Breathe out';
      clockEl.textContent = formatCountdown(s);
    } else {
      phaseEl.textContent = 'Ready';
      clockEl.textContent = `${breathMins}:00`;
    }
    if (b) b.textContent = breathEnd ? 'Stop' : 'Start';
  }
}
setInterval(tick, 500);

function calendar(k) {
  const start = `${k.slice(0, 8)}01`;
  const d = dt(start);
  const n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return `<article>${title(fmt(k, { month: 'long', year: 'numeric' }), btn('＋ Event', "edit('Events')"))}
    <div class="calendar">${week(start).map((a) => `<b>${esc(fmt(a, { weekday: 'short' }))}</b>`).join('')}${'<span></span>'.repeat((d.getDay() + 6) % 7)}${seq(n)
    .map((i) => {
      const a = add(start, i);
      const r = schedule(a);
      return btn(
        `${i + 1}${a === today() ? ' •' : ''}${r.slice(0, 2).map((x) => `<small>${esc(x.name)}</small>`).join('')}${r.length > 2 ? `<small>+${r.length - 2}</small>` : ''}`,
        `go('Daily plan','${a}')`,
        a === date ? 'active' : '',
        r.map((x) => x.name).join(', ')
      );
    })
    .join('')}</div></article>`;
}

function schedule(k) {
  return db.items
    .filter((x) => ['Tasks', 'Events', 'Important dates', 'Meals', 'Workouts'].includes(x.kind) && x.date === k)
    .sort((a, b) => a.time.localeCompare(b.time));
}

function timeline() {
  return `<article class="wide">${title('Day timeline', btn('＋ Event', "edit('Events')"))}
    <div class="track">${schedule(date)
      .filter((x) => x.time)
      .map(
        (x, i) =>
          `<button type="button" onclick="edit('${sanitizeItemKind(x.kind)}','${safeId(x.id)}')" style="left:${Math.min(70, parseInt(x.time, 10) * 4.16)}%;top:${(i % 4) * 28 + 5}px">${esc(`${x.time} ${x.name}`)}</button>`
      )
      .join('')}${date === today() ? `<div style="position:absolute;left:${(new Date().getHours() / 24) * 100}%;height:100%;width:1px;background:white"></div>` : ''}
      <div class="row timeline-axis"><span>0h</span><span>6am</span><span>Noon</span><span>6pm</span><span>24h</span></div></div></article>`;
}

function carry() {
  const a = items('Tasks').filter((x) => x.date < date && !x.checked);
  return `<article>${title('From before')}${a.map((x) => entry(x, true)).join('') || '<small>All caught up</small>'}</article>`;
}

function tracker() {
  const w = week(date);
  const t = today();
  const activeHabits = db.habits.filter((h) => w.some((k) => hab(k).includes(h)));
  const totalScheduled = activeHabits.reduce((sum, h) => sum + w.filter((k) => hab(k).includes(h)).length, 0);
  const totalDone = activeHabits.reduce(
    (sum, h) => sum + w.filter((k) => hab(k).includes(h) && done(h, read(k))).length,
    0
  );
  const subtitle = activeHabits.length
    ? `<p class="tracker-sub dim">${esc(fmt(w[0], { month: 'short', day: 'numeric' }))} – ${esc(fmt(w[6], { month: 'short', day: 'numeric' }))} · <span class="num">${totalDone} of ${totalScheduled}</span> completed</p>`
    : '';
  const body = activeHabits.length
    ? `<div class="tracker-scroll"><table class="tracker-table">
        <thead>
          <tr>
            <th class="tracker-col-habit">Habit</th>
            ${w
              .map((k) => {
                const cls = [k === t ? 'tracker-today' : '', k === date ? 'tracker-selected' : ''].filter(Boolean).join(' ');
                const fullDow = esc(fmt(k, { weekday: 'short' }));
                const shortDow = esc(fmt(k, { weekday: 'narrow' }));
                const dayNum = +k.slice(-2);
                return `<th class="${cls}" scope="col" title="${esc(fmt(k, { weekday: 'long', month: 'short', day: 'numeric' }))}">
                  <span class="th-dow-full">${fullDow}</span><span class="th-dow-short">${shortDow}</span>
                  <span class="th-day num">${dayNum}</span>
                </th>`;
              })
              .join('')}
            <th class="tracker-col-score" scope="col">Done</th>
          </tr>
        </thead>
        <tbody>
          ${activeHabits
            .map((h) => {
              const scheduledDays = w.filter((k) => hab(k).includes(h));
              const doneCount = scheduledDays.filter((k) => done(h, read(k))).length;
              const completeRow = scheduledDays.length > 0 && doneCount === scheduledDays.length;
              return `<tr>
                <td class="tracker-col-habit">
                  <button type="button" class="tracker-name" onclick="habitEdit('${safeId(h.id)}')" title="Edit ${esc(h.name)}">
                    <span class="tracker-name-text">${esc(h.name)}</span>
                    <span class="tracker-name-score num">${doneCount}/${scheduledDays.length}</span>
                  </button>
                </td>
                ${w
                  .map((k) => {
                    const isScheduled = hab(k).includes(h);
                    const isDone = isScheduled && done(h, read(k));
                    const tdCls = [k === t ? 'tracker-today' : '', k === date ? 'tracker-selected' : ''].filter(Boolean).join(' ');
                    if (!isScheduled) {
                      return `<td class="${tdCls}"><span class="tracker-off" aria-hidden="true">·</span></td>`;
                    }
                    const label = `${isDone ? 'Mark undone' : 'Mark done'}: ${h.name} on ${fmt(k, { weekday: 'short', month: 'short', day: 'numeric' })}`;
                    return `<td class="${tdCls}"><button type="button" class="tracker-dot ${isDone ? 'is-done' : ''}" onclick="flip('${safeId(h.id)}','${k}')" aria-pressed="${isDone}" aria-label="${esc(label)}">${isDone ? navIcon('Check', 14) : ''}</button></td>`;
                  })
                  .join('')}
                <td class="tracker-col-score num ${completeRow ? 'is-complete' : ''}">${doneCount}/${scheduledDays.length}</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table></div>`
    : `<div class="habit-empty"><strong>No habits scheduled this week</strong><span>Add a habit to track your daily rhythm across the week.</span></div>`;
  return `<article class="tracker-card">${title('Weekly habits', btn('＋ Add habit', 'habitEdit()', 'mini'))}${subtitle}${body}</article>`;
}

function review() {
  const w = week(date);
  const k = w[0];
  const r = db.reviews[k] || {};
  const a = w.flatMap(tasks);
  return `<article>${title('Weekly review')}${esc(k)} – ${esc(w[6])} · ${complete(a)} of ${a.length} tasks done ${chart((j) => [pct(num(j), hab(j).length), num(j)])}${[
    'Wins',
    'Lessons',
    'Next week',
  ]
    .map((n) => area(n, n, r[n]).replace('<textarea', `<textarea oninput="updateReview('${k}',name,value)"`))
    .join('')}</article>`;
}

function updateReview(k, fieldName, value) {
  if (!safeDate(k) || !['Wins', 'Lessons', 'Next week'].includes(fieldName)) return;
  (db.reviews[k] ??= {})[fieldName] = value;
  save();
}

function wheel() {
  const a = items('Goals');
  const p = (i, r) => [200 + r * Math.cos((i * Math.PI) / 3), 200 + r * Math.sin((i * Math.PI) / 3)];
  const labels = ['Habits', 'Goals', 'To-do', 'Journal', 'Vision', 'Today'];
  const subs = [
    `${num(date)} of ${hab(date).length}`,
    `${Math.round(a.reduce((s, x) => s + pct(x.value, x.target), 0) / (a.length || 1))}%`,
    `${items('Tasks').filter((x) => !x.checked).length} open`,
    day.note ? 'Written' : 'Open',
    `${items('Dreams').length} dreams`,
    `${tasks(date).length - complete(tasks(date))} left`,
  ];
  return `<div class="center"><h1>Your ${esc(date.slice(0, 4))}</h1><svg class="wheel" viewBox="0 0 400 400">${labels
    .map((l, i) => {
      const [x, y] = p(i + 0.5, 129);
      const v = ['Habits', 'Goals', 'Daily plan', 'Journal', 'Dreams', 'Today'][i];
      return `<g role="button" tabindex="0" onclick="go('${v}')" onkeydown="if(event.key==='Enter')this.onclick()"><path fill="${i % 2 ? '#f6cddc' : '#d6c3ef'}" d="M${p(i, 187)}A187 187 0 0 1 ${p(i + 1, 187)}L${p(i + 1, 75)}A75 75 0 0 0 ${p(i, 75)}Z"/><text x="${x}" y="${y}" font-family="Georgia" font-size="19" text-anchor="middle" fill="#412d49">${l}<tspan x="${x}" dy="17" font-size="12">${esc(subs[i])}</tspan></text></g>`;
    })
    .join('')}<circle cx="200" cy="200" r="69" fill="#35213e"/><text x="200" y="209" fill="#fff" font-family="Georgia" text-anchor="middle" font-size="25">Daynoura</text></svg>${btn('Open Today', "go('Today',today())", 'primary')} ${btn('Replay intro', 'render()')}<label><input type="checkbox" onchange="setLaunch(checked)" ${db.launch ? 'checked' : ''}> Play on launch</label></div>`;
}

function backup() {
  downloadJson(db, `Daynoura-${today()}.json`);
  toast('Backup downloaded');
}

async function restore(file) {
  if (!file) return;
  try {
    let d = JSON.parse(await file.text());
    if (d.labels && Array.isArray(d.labels) && d.days) {
      const old = d;
      d = createDefaultPlannerState();
      d.name = String(old.name || '').slice(0, 64);
      d.dark = !old.light;
      d.habits = old.labels.map((name, i) => ({ name: String(name || 'Habit').slice(0, 80), id: `old${i}`, type: '' }));
      for (const [k, x] of Object.entries(old.days)) {
        if (!safeDate(k) || !x) continue;
        d.days[k] = {
          ...emptyDay(),
          ...x,
          done: Object.fromEntries((x.done || []).map((v, i) => [`old${i}`, Boolean(v)])),
        };
      }
    }
    if (!validatePlannerData(d)) throw new Error('Invalid backup structure');
    const ok = await askConfirm('Restore backup', 'Replace all current planner data with this backup file?', 'Restore');
    if (!ok) return;
    db = d;
    failed = false;
    warn('');
    save();
    go('Today', today());
    toast('Backup restored');
  } catch {
    showNotice('Restore failed', 'Could not restore this file. Choose a valid Daynoura JSON backup.');
  }
}

function settings() {
  const lightIcons = ['AutoLight', 'Sun', 'Sunset', 'Moon'];
  const lightNames = ['Automatic', 'Day', 'Sunset', 'Night'];
  const tabs = ['Appearance', 'Profile', 'Planner'];

  const tabBar = `<div class="tab-bar" role="tablist">${tabs
    .map(
      (t) =>
        `<button type="button" role="tab" aria-selected="${settingsTab === t}" class="${settingsTab === t ? 'tab-active' : ''}" onclick="setSettingsTab('${t}')">${esc(t)}</button>`
    )
    .join('')}</div>`;

  if (settingsTab === 'Profile') {
    return `${tabBar}
    <div class="two">
      <article>${title('My planner', btn('Guided setup', 'setup()'))}
        <form id="custom" onsubmit="event.preventDefault();customize(this)">
          ${field('name', 'Name', db.name, 'text', 'maxlength="64"')}
          ${field('water', 'Water goal · glasses', db.water, 'number', 'min="1" max="32" required')}
          ${field('sleep', 'Sleep goal · hours', db.sleep, 'number', 'min="1" max="12" step=".25" required')}
          <label>Landscape<select name="scene">${opts(scenes, db.scene)}</select></label>
          <label>Time of day<select name="light">${opts(lightNames, db.light)}</select></label>
          <label>Meadow companion<select name="pet">${opts(['Bunny', 'Frog', 'Cat'], db.pet)}</select></label>
          <label><input type="checkbox" name="motion" ${db.motion ? 'checked' : ''}> Animate scenes</label>
          <label><input type="checkbox" name="launch" ${db.launch ? 'checked' : ''}> Open with the year wheel</label>
          <button class="primary">Save &amp; view</button>
        </form>
      </article>
      <article>${title('Quick actions')}
        <p class="dim">Manage your synced account, habits, and offline backups.</p>
        <div class="flex" style="margin-top:14px">
          ${link('Edit habits', 'Habits')}
          ${link('Account & sync', 'Account')}
          ${link('Backup & restore', 'Backup')}
        </div>
      </article>
    </div>`;
  }

  if (settingsTab === 'Planner') {
    return `${tabBar}
    <div class="two">
      <article>${title('Planner setup')}
        <p class="dim">Customize your daily rhythm, habits, and launch screen.</p>
        <div class="flex" style="margin-top:14px">
          ${btn('Guided setup', 'setup()', 'primary')}
          ${link('Edit habits', 'Habits')}
          ${link('Weekly review', 'Weekly review')}
        </div>
      </article>
      <article>${title('Data & account')}
        <p class="dim">Your entries stay protected across updates with additive cloud sync and local backups.</p>
        <div class="flex" style="margin-top:14px">
          ${link('Account & sync', 'Account')}
          ${link('Backup & restore', 'Backup')}
        </div>
      </article>
    </div>`;
  }

  // Default: Appearance tab with illustrated scene cards
  return `${tabBar}
  <article>
    ${title('Your view', btn(db.dark ? 'Switch to light mode' : 'Switch to dark mode', 'toggleDark()', 'mini'))}
    <p class="dim" style="margin-top:-6px">Choose the animated landscape shown on Today. Completing habits lights it up.</p>
    <div class="scene-grid">${scenes
      .map((_, i) => {
        const meta = SCENE_META[i];
        const sel = db.scene === i;
        return `<button type="button" class="scene-card ${sel ? 'selected' : ''}" onclick="setScene(${i})">
          <div class="scene-thumb-wrap">${scenePreviewSvg(i)}${sel ? `<span class="scene-check">${navIcon('Check', 14)}</span>` : ''}</div>
          <div class="scene-card-meta"><strong>${esc(meta.name)}</strong><span>${esc(meta.desc)}</span></div>
        </button>`;
      })
      .join('')}</div>

    <h3 style="margin-top:18px;font-size:17px">Daylight</h3>
    <div class="light-seg">${lightNames
      .map(
        (lbl, i) =>
          `<button type="button" class="${db.light === i ? 'selected' : ''}" onclick="setLight(${i})">${navIcon(lightIcons[i], 19)}<span>${esc(lbl)}</span></button>`
      )
      .join('')}</div>

    <label style="margin:6px 0 18px"><input type="checkbox" ${db.motion ? 'checked' : ''} onchange="setMotion(checked)"> Animate scenes smoothly</label>

    <h3 style="font-size:17px">Color theme</h3>
    <div class="theme-grid">${themes
      .map(
        (s, i) =>
          `<button type="button" class="theme-swatch ${db.theme === i ? 'selected' : ''}" onclick="setTheme(${i})"><span class="theme-swatch-bar" style="background:${acc[i]}"></span>${db.theme === i ? '✓ ' : ''}${esc(s)}</button>`
      )
      .join('')}</div>
  </article>
  ${
    !isStandalonePwa() && (deferredInstallPrompt || isIosDevice())
      ? `<article class="install-card">
          ${title('Install Daynoura')}
          <p class="dim" style="margin-top:-4px">Add Daynoura to your home screen for a fast, full-screen app experience with offline support.</p>
          <div class="flex" style="margin-top:12px">
            ${btn(isIosDevice() && !deferredInstallPrompt ? 'How to install on iOS' : 'Install app', 'installPwaApp()', 'primary')}
          </div>
        </article>`
      : ''
  }`;
}

function setTheme(i) {
  db.theme = i;
  db.dark = [0, 5, 9, 11].includes(i);
  commit();
}

function customize(f) {
  const a = Object.fromEntries(new FormData(f));
  Object.assign(db, {
    name: String(a.name || '').trim().slice(0, 64),
    water: Math.min(32, Math.max(1, Math.round(Number(a.water) || 8))),
    sleep: Math.min(12, Math.max(1, Number(a.sleep) || 8)),
    scene: Number(a.scene) || 0,
    light: Number(a.light) || 0,
    pet: Number(a.pet) || 0,
    motion: Boolean(a.motion),
    launch: Boolean(a.launch),
  });
  save();
  go('Today');
}

function greetingPeriod(h = new Date().getHours()) {
  if (h < 5 || h >= 21) return 'night';
  if (h < 12) return 'morning';
  if (h < 18) return 'afternoon';
  return 'evening';
}

function greetingName() {
  const candidates = [
    db.name,
    userProfile?.display_name,
    currentUser?.user_metadata?.display_name,
    currentUser?.email ? currentUser.email.split('@')[0] : '',
  ];
  for (const raw of candidates) {
    const trimmed = String(raw || '').trim().slice(0, 64);
    if (trimmed) return trimmed;
  }
  return '';
}

function greeting() {
  const name = greetingName();
  return `Good ${greetingPeriod()}${name ? `, ${esc(name)}` : ''}`;
}

function hero() {
  const meta = SCENE_META[db.scene] || SCENE_META[0];
  const doneCount = num(date);
  const totalCount = hab(date).length;
  const lightIcons = ['AutoLight', 'Sun', 'Sunset', 'Moon'];
  const lightTitles = ['Automatic light', 'Day', 'Sunset', 'Night'];
  const streakCount = streakDays();
  const xpCount = xp(date);
  const hour = new Date().getHours();
  const effectiveLight = db.light || (hour < 6 || hour >= 19 ? 3 : hour >= 16 ? 2 : 1);
  const dockTone = effectiveLight === 3 || db.dark ? 'dock-night' : effectiveLight === 2 ? 'dock-sunset' : 'dock-day';

  return `<div class="hero-wrap ${dockTone}">
    <section>
      <canvas id="art"></canvas>
      <div id="sky">
        <div class="hero-top">
          <button type="button" class="hero-menu-btn" onclick="toggleDrawer()" aria-label="Open menu" title="Menu">${navIcon('SidebarMenu', 18)}</button>
          <div class="hero-copy">
            <h1>${greeting()}</h1>
            <p class="hero-sub">${esc(fmt(date))}<span class="hero-sub-count"> · ${doneCount} of ${totalCount} ${esc(meta.unit)}</span></p>
            <div class="hero-tasks mobilehide">${taskSummary()}</div>
          </div>
          <div class="hero-stats">
            <button type="button" class="hero-stat-btn" onclick="go('Weekly review')" title="Current day streak">${navIcon('Flame', 14)}<span id="heroStreak">${streakCount} d</span></button>
            <button type="button" class="hero-stat-btn" onclick="go('Orchard')" title="Today's XP">${navIcon('Sparkle', 14)}<span id="heroXp">${xpCount} XP</span></button>
          </div>
        </div>
      </div>
      <div hidden id="hint"></div>
    </section>
    <div class="hero-dock ${dockTone}">
      <div class="hero-dock-progress">
        <span class="hero-dock-badge">${navIcon(meta.icon, 16)}</span>
        <div class="hero-dock-text">
          <strong>${doneCount}/${totalCount}</strong>
          <span>${esc(meta.unit)}</span>
        </div>
      </div>
      <div class="hero-dock-controls">
        <div class="dock-seg" role="group" aria-label="Time of day">
          ${lightIcons
            .map(
              (ico, i) =>
                `<button type="button" class="${db.light === i ? 'dock-on' : ''}" onclick="setLight(${i})" title="${lightTitles[i]}" aria-label="${lightTitles[i]}">${navIcon(ico, 15)}</button>`
            )
            .join('')}
        </div>
        <span class="dock-divider" aria-hidden="true"></span>
        <button type="button" class="dock-scene-btn" onclick="openScenePicker()" title="Change landscape & appearance" aria-label="Change landscape and appearance">
          ${navIcon('Palette', 15)}
        </button>
      </div>
    </div>
  </div>`;
}

function cycleLight() {
  db.light = (db.light + 1) % 4;
  commit();
}

function pages() {
  const grid = (s) => `<div class="grid">${s}</div>`;
  const eventCard = () => card('Events', [...onDate('Events'), ...onDate('Important dates')], 'Events & reminders');
  const taskCard = () => card('Tasks', tasks(date), 'My tasks');
  const summary = () => `<article>${title('Habits this week')}${chart((k) => [pct(num(k), hab(k).length), num(k)])}${link('Weekly review', 'Weekly review')}</article>`;

  switch (view) {
    case 'Today':
      return (
        hero() +
        weekstrip() +
        grid(
          habits() +
            water() +
            taskCard() +
            card('Goals', items('Goals'), 'My goals') +
            mood() +
            carry() +
            eventCard() +
            summary() +
            timeline() +
            balance() +
            shelf() +
            sleep() +
            orchard() +
            breathe() +
            card('Self care', items('Self care')) +
            journal() +
            card('Meals', onDate('Meals'))
        )
      );
    case 'Index':
      return intro() + wheel();
    case 'Dreams':
      return title('Vision board', btn('＋ Dream', "edit('Dreams')")) + gallery();
    case 'Year':
      return (
        title(esc(date.slice(0, 4))) +
        grid(
          seq(12)
            .map((i) => {
              const k = `${date.slice(0, 4)}-${pad(i + 1)}-01`;
              const a = db.items.filter((x) => x.date.startsWith(k.slice(0, 7)) && ['Tasks', 'Events', 'Important dates'].includes(x.kind));
              return `<article>${title(esc(fmt(k, { month: 'long' })), btn('↗', `go('Month','${k}')`))}${a.length} planned · ${complete(a)} done ${bar(pct(complete(a), a.length))}${a.slice(0, 3).map((x) => esc(x.name)).join(' · ')}</article>`;
            })
            .join('')
        )
      );
    case 'Month':
      return calendar(date);
    case 'Week':
      return (
        weekstrip() +
        grid(week(date).map((k) => card('Tasks', schedule(k), btn(esc(fmt(k, { weekday: 'short', day: 'numeric' })), `go('Daily plan','${k}')`, 'plain'), k)).join(''))
      );
    case 'Daily plan':
      return weekstrip() + grid(timeline() + taskCard() + carry() + eventCard() + card('Meals', onDate('Meals')) + card('Workouts', onDate('Workouts')) + fullTasks());
    case 'Habits':
      return weekstrip() + tracker() + grid(habits() + summary());
    case 'Weekly review':
      return weekstrip() + review() + tracker();
    case 'Journal':
      return weekstrip() + grid(journal() + mood());
    case 'Library':
      return `<div class="library-page">${shelf()}${journal()}${card('Notebook', items('Notebook').sort((a, b) => b.date.localeCompare(a.date)))}</div>`;
    case 'Sleep':
      return `<div class="sleep-page">${sleep()}${breathe()}</div>`;
    case 'Orchard':
      return grid(orchard() + balance() + summary());
    case 'Breathe':
      return breathe();
    case 'Customize':
      return settings();
    case 'Account':
      return accountPage();
    case 'Backup':
      return `<article>${title('Offline data & backup')}
        <p>Your entries are saved locally in IndexedDB (and <code>GlowPlanner.v2</code> in offline mode). Download a JSON copy before clearing browser data.</p>
        <div class="flex">${btn('Download backup', 'backup()', 'primary')}${currentUser ? btn('Export cloud account', 'doAccountExport()') : ''}</div>
        <label>Restore a Daynoura or Glow JSON backup, including the earlier demo<input type="file" accept=".json" onchange="restore(files[0])"></label>
      </article>`;
    case 'Meals':
    case 'Workouts':
      return weekstrip() + card(view, onDate(view));
    default: {
      const sk = sanitizeItemKind(view);
      return card(sk || 'Tasks', items(sk || 'Tasks').sort((a, b) => a.date.localeCompare(b.date)));
    }
  }
}

const SETUP_DEFAULT_HABITS = [
  { id: 'h0', name: 'Drink water', type: 'water' },
  { id: 'h1', name: 'Move for 30 minutes', type: '' },
  { id: 'h2', name: 'Sleep', type: 'sleep' },
  { id: 'h3', name: 'Read 10 pages', type: '' },
  { id: 'h4', name: 'Meditate', type: '' },
  { id: 'h5', name: 'Skincare', type: '' },
  { id: 'h6', name: 'Journal', type: 'journal' },
  { id: 'h7', name: 'Plan tomorrow', type: '' },
];

function detectedTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function initSetupDraft() {
  const existingHabits = Array.isArray(db.habits) && db.habits.length ? db.habits.map((h) => ({ ...h })) : SETUP_DEFAULT_HABITS.map((h) => ({ ...h }));
  const catalog = [...SETUP_DEFAULT_HABITS];
  for (const h of existingHabits) {
    if (!catalog.some((c) => c.name.toLowerCase() === String(h.name || '').toLowerCase())) {
      catalog.push({ id: h.id || uid(), name: h.name, type: h.type || '' });
    }
  }
  const selectedIds = existingHabits.map((h) => {
    const match = catalog.find((c) => c.name.toLowerCase() === String(h.name || '').toLowerCase());
    return match ? match.id : h.id;
  });
  const tz = userProfile?.timezone || detectedTimezone();
  return {
    ...db,
    name: String(db.name || greetingName() || '').slice(0, 64),
    timezone: String(tz).slice(0, 64),
    water: Number(db.water) || 8,
    sleep: Number(db.sleep) || 8,
    pet: Number(db.pet) || 0,
    habitCatalog: catalog,
    selectedHabitIds: selectedIds,
    customHabit: '',
  };
}

function setup(i = 0) {
  closePop();
  closeDrawer();
  if (view !== 'Setup') {
    setupReturnView = PUBLIC_VIEWS.has(view) ? (db.launch ? 'Index' : 'Today') : view;
  }
  if (i === 0 || !setupDraft) {
    setupDraft = initSetupDraft();
  }
  setupStep = Math.max(0, Math.min(4, Number(i) || 0));
  view = 'Setup';
  render();
  if (typeof window !== 'undefined' && window.scrollTo) window.scrollTo({ top: 0, behavior: 'auto' });
}

function setupDraftPick(key, val) {
  if (!setupDraft) return;
  if (key === 'theme') {
    setupDraft.theme = Number(val);
    setupDraft.dark = [0, 5, 9, 11].includes(setupDraft.theme);
  } else if (key === 'dark') {
    setupDraft.dark = Boolean(val);
  } else if (key === 'motion' || key === 'launch') {
    setupDraft[key] = Boolean(val);
  } else if (key === 'scene' || key === 'light' || key === 'pet') {
    setupDraft[key] = Number(val);
  } else if (key === 'name' || key === 'timezone' || key === 'customHabit') {
    setupDraft[key] = String(val ?? '').slice(0, 64);
  } else if (key === 'water') {
    setupDraft.water = Math.max(1, Math.min(32, Math.round(Number(val) || 8)));
  } else if (key === 'sleep') {
    setupDraft.sleep = Math.max(1, Math.min(12, Math.round((Number(val) || 8) * 4) / 4));
  }
  if (['scene', 'theme', 'dark', 'light', 'pet', 'motion', 'launch', 'water', 'sleep'].includes(key)) {
    render();
  }
}

function setupToggleHabit(id) {
  if (!setupDraft) return;
  const set = new Set(setupDraft.selectedHabitIds || []);
  if (set.has(id)) {
    if (set.size <= 1) {
      toast('Keep at least one starter habit');
      return;
    }
    set.delete(id);
  } else {
    set.add(id);
  }
  setupDraft.selectedHabitIds = [...set];
  render();
}

function setupAddCustomHabit() {
  if (!setupDraft) return;
  const inp = $('setupCustomHabit');
  const name = String(inp ? inp.value : setupDraft.customHabit || '').trim().slice(0, 48);
  if (!name) return;
  if (setupDraft.habitCatalog.some((h) => h.name.toLowerCase() === name.toLowerCase())) {
    toast('That habit is already in the list');
    return;
  }
  const item = { id: `h_${uid()}`, name, type: '' };
  setupDraft.habitCatalog.push(item);
  setupDraft.selectedHabitIds.push(item.id);
  setupDraft.customHabit = '';
  render();
}

function setupAdjust(key, delta) {
  if (!setupDraft) return;
  if (key === 'water') setupDraftPick('water', (Number(setupDraft.water) || 8) + delta);
  if (key === 'sleep') setupDraftPick('sleep', (Number(setupDraft.sleep) || 8) + delta);
}

async function finishSetup(skip = false) {
  const d = setupDraft;
  if (d && !skip) {
    db.name = String(d.name || '').trim().slice(0, 64);
    db.scene = Number(d.scene) || 0;
    db.theme = Number(d.theme ?? db.theme);
    db.dark = Boolean(d.dark);
    db.light = Number(d.light) || 0;
    db.pet = Number(d.pet) || 0;
    db.water = Math.max(1, Math.min(32, Math.round(Number(d.water) || 8)));
    db.sleep = Math.max(1, Math.min(12, Math.round((Number(d.sleep) || 8) * 4) / 4));
    db.motion = Boolean(d.motion);
    db.launch = Boolean(d.launch);
    const chosen = (d.habitCatalog || []).filter((h) => (d.selectedHabitIds || []).includes(h.id));
    if (chosen.length) {
      db.habits = chosen.map((h) => ({ id: h.id, name: h.name, type: h.type || '' }));
    }
    save();
    if (currentUser && isOnline()) {
      try {
        const res = await updateOwnProfile(currentUser.id, {
          displayName: db.name,
          timezone: String(d.timezone || detectedTimezone()).slice(0, 64),
        });
        if (res.ok && res.profile) userProfile = res.profile;
      } catch {
        // Non-blocking profile update
      }
    }
  } else if (skip) {
    save();
  }

  if (currentUser) {
    await setMeta(`setupDone:${currentUser.id}`, '1');
    await setMeta(`needsSetup:${currentUser.id}`, '0');
    await setMeta(`pendingName:${currentUser.id}`, '');
  }

  const wasFirstRun = setupIsFirstRun;
  setupIsFirstRun = false;
  setupDraft = null;
  const target = wasFirstRun ? (db.launch ? 'Index' : 'Today') : db.launch ? 'Index' : setupReturnView || 'Today';
  view = PUBLIC_VIEWS.has(target) ? 'Today' : target;
  render();
  toast(skip ? 'Setup skipped — customize anytime in Settings' : wasFirstRun ? `Welcome to Daynoura${db.name ? `, ${db.name}` : ''}` : 'Planner updated');

  if (wasFirstRun && currentUser) {
    await maybePromptMigration(currentUser.id);
  }
}

function setupPage() {
  if (!setupDraft) setupDraft = initSetupDraft();
  const d = setupDraft;
  const stepMeta = [
    { short: 'You', title: 'Welcome to Daynoura', sub: 'Start with a few details so your planner feels like home.' },
    { short: 'Scene', title: 'Choose your landscape', sub: 'Completing habits lights up the view on your Today screen.' },
    { short: 'Style', title: 'Polish your palette', sub: 'Pick light or dark mode, your accent color, and a companion.' },
    { short: 'Goals', title: 'Shape your daily rhythm', sub: 'Set comfortable water and sleep targets and pick starter habits.' },
    { short: 'Ready', title: 'Your planner is ready', sub: 'Review your choices and step into your calm daily space.' },
  ];
  const lightIcons = ['AutoLight', 'Sun', 'Sunset', 'Moon'];
  const lightNames = ['Automatic', 'Day', 'Sunset', 'Night'];
  const petNames = ['Bunny', 'Frog', 'Cat'];
  const meta = stepMeta[setupStep];
  const liveGreeting = `Good ${greetingPeriod()}${d.name.trim() ? `, ${d.name.trim()}` : ''}`;

  let content = '';
  if (setupStep === 0) {
    content = `
      <div class="setup-preview-banner">
        <div class="setup-preview-art">${scenePreviewSvg(d.scene)}</div>
        <div class="setup-preview-copy">
          <strong id="setupGreetPreview">${esc(liveGreeting)}</strong>
          <span>Light for your daily rhythm.</span>
        </div>
      </div>
      <label>How should Daynoura greet you?
        <input type="text" id="setupNameInput" maxlength="64" placeholder="Your first name" value="${esc(d.name)}" autofocus oninput="setupDraftPick('name',value);const g=document.getElementById('setupGreetPreview');if(g)g.textContent='Good ${greetingPeriod()}'+(value.trim()?', '+value.trim():'')">
      </label>
      <label>Your timezone
        <input type="text" maxlength="64" placeholder="e.g. America/New_York" value="${esc(d.timezone)}" oninput="setupDraftPick('timezone',value)">
      </label>
      <p class="dim" style="margin-top:4px">Everything you choose here can be changed anytime inside Settings.</p>`;
  } else if (setupStep === 1) {
    content = `
      <div class="scene-grid setup-scene-grid">${scenes
        .map((_, idx) => {
          const sm = SCENE_META[idx];
          const sel = d.scene === idx;
          return `<button type="button" class="scene-card ${sel ? 'selected' : ''}" onclick="setupDraftPick('scene',${idx})">
            <div class="scene-thumb-wrap">${scenePreviewSvg(idx)}${sel ? `<span class="scene-check">${navIcon('Check', 14)}</span>` : ''}</div>
            <div class="scene-card-meta"><strong>${esc(sm.name)}</strong><span>${esc(sm.desc)}</span></div>
          </button>`;
        })
        .join('')}</div>
      <h3 class="setup-subhead">Daylight</h3>
      <div class="light-seg">${lightNames
        .map(
          (lbl, idx) =>
            `<button type="button" class="${d.light === idx ? 'selected' : ''}" onclick="setupDraftPick('light',${idx})">${navIcon(lightIcons[idx], 19)}<span>${esc(lbl)}</span></button>`
        )
        .join('')}</div>
      <label class="setup-check-row"><input type="checkbox" ${d.motion ? 'checked' : ''} onchange="setupDraftPick('motion',checked)"> <span>Animate scenes smoothly</span></label>`;
  } else if (setupStep === 2) {
    content = `
      <h3 class="setup-subhead">Appearance mode</h3>
      <div class="setup-mode-grid">
        <button type="button" class="setup-mode-card ${!d.dark ? 'selected' : ''}" onclick="setupDraftPick('dark',false)">
          ${navIcon('Sun', 20)}<strong>Light</strong><span>Soft airy paper</span>
        </button>
        <button type="button" class="setup-mode-card ${d.dark ? 'selected' : ''}" onclick="setupDraftPick('dark',true)">
          ${navIcon('Moon', 20)}<strong>Dark</strong><span>Calm twilight glow</span>
        </button>
      </div>
      <h3 class="setup-subhead">Color theme</h3>
      <div class="theme-grid setup-theme-grid">${themes
        .map(
          (s, idx) =>
            `<button type="button" class="theme-swatch ${d.theme === idx ? 'selected' : ''}" onclick="setupDraftPick('theme',${idx})"><span class="theme-swatch-bar" style="background:${acc[idx]}"></span>${d.theme === idx ? '✓ ' : ''}${esc(s)}</button>`
        )
        .join('')}</div>
      <h3 class="setup-subhead">Meadow companion</h3>
      <div class="setup-pet-grid">${petNames
        .map(
          (p, idx) =>
            `<button type="button" class="setup-chip-card ${d.pet === idx ? 'selected' : ''}" onclick="setupDraftPick('pet',${idx})"><strong>${esc(p)}</strong></button>`
        )
        .join('')}</div>`;
  } else if (setupStep === 3) {
    const selectedSet = new Set(d.selectedHabitIds || []);
    content = `
      <div class="setup-goals-grid">
        <div class="setup-goal-card">
          <div class="setup-goal-top"><span>Water goal</span><strong class="num">${esc(d.water)} glasses</strong></div>
          <div class="setup-stepper">
            <button type="button" onclick="setupAdjust('water',-1)" aria-label="Decrease water goal">−</button>
            <input type="number" min="1" max="32" value="${esc(d.water)}" aria-label="Water goal glasses" onchange="setupDraftPick('water',value)">
            <button type="button" onclick="setupAdjust('water',1)" aria-label="Increase water goal">+</button>
          </div>
        </div>
        <div class="setup-goal-card">
          <div class="setup-goal-top"><span>Sleep goal</span><strong class="num">${esc(d.sleep)} hrs</strong></div>
          <div class="setup-stepper">
            <button type="button" onclick="setupAdjust('sleep',-0.5)" aria-label="Decrease sleep goal">−</button>
            <input type="number" min="1" max="12" step="0.25" value="${esc(d.sleep)}" aria-label="Sleep goal hours" onchange="setupDraftPick('sleep',value)">
            <button type="button" onclick="setupAdjust('sleep',0.5)" aria-label="Increase sleep goal">+</button>
          </div>
        </div>
      </div>
      <div class="setup-habits-head">
        <h3 class="setup-subhead" style="margin:0">Starter habits</h3>
        <span class="dim num">${selectedSet.size} selected</span>
      </div>
      <div class="setup-habit-chips">${d.habitCatalog
        .map((h) => {
          const on = selectedSet.has(h.id);
          return `<button type="button" class="setup-habit-chip ${on ? 'selected' : ''}" onclick="setupToggleHabit('${safeId(h.id)}')" aria-pressed="${on}">${on ? navIcon('Check', 14) : ''}<span>${esc(h.name)}</span></button>`;
        })
        .join('')}</div>
      <div class="setup-add-habit">
        <input type="text" id="setupCustomHabit" maxlength="48" placeholder="Add your own habit…" value="${esc(d.customHabit || '')}" onkeydown="if(event.key==='Enter'){event.preventDefault();setupAddCustomHabit();}">
        <button type="button" onclick="setupAddCustomHabit()">Add</button>
      </div>`;
  } else {
    const selectedCount = (d.selectedHabitIds || []).length;
    content = `
      <div class="setup-preview-banner">
        <div class="setup-preview-art">${scenePreviewSvg(d.scene)}</div>
        <div class="setup-preview-copy">
          <strong>${esc(liveGreeting)}</strong>
          <span>${esc(SCENE_META[d.scene]?.name || 'Scene')} · ${esc(lightNames[d.light] || 'Automatic')} · ${d.dark ? 'Dark' : 'Light'}</span>
        </div>
      </div>
      <div class="setup-summary-grid">
        <div class="setup-summary-item"><span>Theme</span><strong>${esc(themes[d.theme] || 'Default')}</strong></div>
        <div class="setup-summary-item"><span>Companion</span><strong>${esc(petNames[d.pet] || 'Bunny')}</strong></div>
        <div class="setup-summary-item"><span>Water &amp; Sleep</span><strong class="num">${esc(d.water)} glasses · ${esc(d.sleep)} hrs</strong></div>
        <div class="setup-summary-item"><span>Starter habits</span><strong class="num">${selectedCount} active</strong></div>
      </div>
      <label class="setup-check-row"><input type="checkbox" ${d.launch ? 'checked' : ''} onchange="setupDraftPick('launch',checked)"> <span>Show the year wheel first when opening Daynoura</span></label>`;
  }

  return `<div class="setup-shell">
    <div class="setup-topbar">
      <div class="brand-lockup"><b class="logo">Daynoura ✧</b><div class="brand-slogan">Planner setup</div></div>
      <button type="button" class="plain setup-skip" onclick="finishSetup(true)">Skip for now</button>
    </div>
    <div class="setup-progress" role="progressbar" aria-valuemin="1" aria-valuemax="${stepMeta.length}" aria-valuenow="${setupStep + 1}">
      ${stepMeta
        .map(
          (st, idx) =>
            `<button type="button" class="setup-step-pill ${idx === setupStep ? 'is-current' : idx < setupStep ? 'is-done' : ''}" onclick="setup(${idx})"><span class="setup-step-dot num">${idx < setupStep ? navIcon('Check', 12) : idx + 1}</span><span class="setup-step-lbl">${esc(st.short)}</span></button>`
        )
        .join('')}
    </div>
    <article class="setup-card">
      <div class="setup-head">
        <small class="num">Step ${setupStep + 1} of ${stepMeta.length}</small>
        <h1>${esc(meta.title)}</h1>
        <p class="dim">${esc(meta.sub)}</p>
      </div>
      <div class="setup-body">${content}</div>
      <div class="setup-footer">
        ${setupStep > 0 ? `<button type="button" onclick="setup(${setupStep - 1})">Back</button>` : '<span></span>'}
        <div class="flex" style="gap:8px">
          ${setupStep < stepMeta.length - 1 ? `<button type="button" class="primary" onclick="setup(${setupStep + 1})">Continue</button>` : `<button type="button" class="primary" onclick="finishSetup(false)">Start my planner</button>`}
        </div>
      </div>
    </article>
  </div>`;
}

function reminders() {
  if (PUBLIC_VIEWS.has(view)) return;
  const now = new Date();
  const stamp = +now;
  if (now.getHours() !== seenHour) {
    seenHour = now.getHours();
    if ($('art')) {
      const h1 = $('sky')?.querySelector('h1');
      if (h1) {
        const name = greetingName();
        h1.textContent = `Good ${greetingPeriod(seenHour)}${name ? `, ${name}` : ''}`;
      }
      startArt();
    }
  }
  const due = db.items.filter((x) => {
    const t = Date.parse(`${x.date}T${x.time}`);
    return !x.checked && x.time && t > lastStamp && t <= stamp && t >= stamp - 3600000;
  });
  lastStamp = stamp;
  if (due.length) {
    $('remind').hidden = false;
    $('remindText').textContent = due.map((x) => `${x.time} · ${x.name}`).join('   /   ');
  }
}
setInterval(reminders, 10000);

function searchAll(q = '') {
  const s = q.trim().toLowerCase();
  const a = db.items.filter((x) => `${x.name} ${x.note} ${x.tag}`.toLowerCase().includes(s));
  const j = Object.keys(db.days).filter((k) => {
    if (!safeDate(k)) return false;
    const x = read(k);
    return [x.memory, x.note, x.grateful].some((t) => t && t.toLowerCase().includes(s));
  });
  $('results').innerHTML =
    a.map((x) => `<p>${btn(esc(x.name), `edit('${sanitizeItemKind(x.kind)}','${safeId(x.id)}')`)} <small>${esc(x.kind)} · ${esc(x.date)}</small></p>`).join('') +
      j.map((k) => `<p>${btn(`Journal · ${esc(k)}`, `go('Journal','${k}')`)}</p>`).join('') || '<p>No entries found</p>';
}

function findAll() {
  popup('Search planner', '<input type="search" placeholder="Search entries and journals" style="width:100%" autofocus oninput="searchAll(value)"><div id="results"></div>');
  searchAll();
}

function gallery() {
  return `<div class="three">${items('Dreams')
    .map(
      (x, i) =>
        `<article style="background:linear-gradient(140deg,color-mix(in srgb,${colors[i % 8]} 32%,var(--card)),var(--card))"><div style="font-size:44px;text-align:center">${['☀', '✈', '♡', '✧', '☾', '⚘'][i % 6]}</div>${entry(x)}${btn('Make a goal', `goalFrom('${safeId(x.id)}')`, 'mini')}</article>`
    )
    .join('')}</div>`;
}

function goalFrom(rawId) {
  const x = byId(safeId(rawId));
  if (!x) return;
  edit('Goals');
  $('editor').elements.name.value = x.name;
  $('editor').elements.note.value = x.note;
}

function streakDays() {
  let n = 0;
  let k = num(date) ? date : add(date, -1);
  while (db.days[k] && num(k)) {
    n++;
    k = add(k, -1);
  }
  return n;
}

function stats() {
  return `${streakDays()} d · ✧ ${xp(date)} XP`;
}

function taskSummary() {
  const a = tasks(date);
  return a.length ? `<div style="max-width:185px;font-size:12px">${complete(a)} / ${a.length} tasks ${bar(pct(complete(a), a.length))}</div>` : '';
}

function intro() {
  return `<div class="introGlow">${items('Dreams')
    .concat(items('Goals'), items('Tasks'))
    .slice(0, 7)
    .map((x, i) => `<span style="left:${8 + i * 12}%;top:${10 + ((i * 37) % 74)}%">${esc(x.name)}</span>`)
    .join('')}</div>`;
}

function fullTasks() {
  return card('Tasks', items('Tasks').filter((x) => !x.checked).sort((a, b) => a.date.localeCompare(b.date)), 'Open tasks');
}

// ============================================================================
// Animated Canvas Scenes (exact Glow Planner artwork preserved)
// ============================================================================
function startArt() {
  cancelAnimationFrame(frame);
  if (artObserver) {
    artObserver.disconnect();
    artObserver = null;
  }
  const el = $('art');
  if (!el) return;
  const hint = $('hint');
  const w = el.clientWidth;
  const H = el.clientHeight;
  if (!w || !H) return;

  if (typeof ResizeObserver !== 'undefined') {
    let observedW = w;
    let observedH = H;
    artObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const nw = Math.round(rect.width);
      const nh = Math.round(rect.height);
      if (nw > 0 && nh > 0 && (Math.abs(nw - observedW) > 2 || Math.abs(nh - observedH) > 2)) {
        observedW = nw;
        observedH = nh;
        requestAnimationFrame(() => {
          if ($('art') === el) startArt();
        });
      }
    });
    artObserver.observe(el);
  }

  const isPublicHero = PUBLIC_VIEWS.has(view);
  const scale = H / 310;
  const W = w / scale;
  const isCompact = w < 640;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const bw = Math.round(w * dpr);
  const bh = Math.round(H * dpr);
  if (!bw || !bh) return;
  const m = db.scene;
  const hour = new Date().getHours();
  const light = db.light || (hour < 6 || hour >= 19 ? 3 : hour >= 16 ? 2 : 1);
  const night = light === 3;
  const sunset = light === 2;
  const hs = hab(date);
  const curDay = day || emptyDay();
  let dots = [];
  const start = performance.now();
  let last = -100;
  const selected = previous;
  previous = null;

  const bg = document.createElement('canvas');
  let c = bg.getContext('2d');
  const pi = Math.PI;
  const T = pi * 2;
  const { sin, cos } = Math;
  let seed = 302;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  bg.width = bw;
  bg.height = bh;
  el.width = bw;
  el.height = bh;
  bg.getContext('2d').setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
  el.getContext('2d').setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);

  function circle(x, y, a, col, b = a, rot = 0) {
    c.fillStyle = col;
    c.beginPath();
    c.ellipse(x, y, Math.max(0.01, a), Math.max(0.01, b), rot, 0, T);
    c.fill();
  }
  function shine(x, y, a, col = '#fff1ad') {
    const g = c.createRadialGradient(x, y, 0, x, y, a);
    g.addColorStop(0, col);
    g.addColorStop(0.24, `${col}77`);
    g.addColorStop(1, `${col}00`);
    circle(x, y, a, g);
  }
  function rect(x, y, a, b, col) {
    c.fillStyle = col;
    c.fillRect(x, y, a, b);
  }
  function path(col, ...p) {
    c.fillStyle = col;
    c.beginPath();
    for (let i = 0; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
    c.fill();
  }
  function line(x, y, a, b, col, t = 1) {
    c.strokeStyle = col;
    c.lineWidth = t;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.stroke();
  }
  function star(x, y, a, col) {
    path(col, x, y - a, x + a * 0.23, y - a * 0.22, x + a * 0.85, y, x + a * 0.22, y + a * 0.2, x, y + a, x - a * 0.22, y + a * 0.22, x - a * 0.85, y, x - a * 0.2, y - a * 0.22);
  }
  function at(x, y, size, f, rot = 0) {
    c.save();
    c.translate(x, y);
    c.rotate(rot);
    c.scale(size, size);
    f();
    c.restore();
  }
  function grad(...a) {
    const g = c.createLinearGradient(0, 0, 0, 310);
    a.forEach((v, i) => g.addColorStop(i / (a.length - 1), v));
    rect(0, 0, W, 310, g);
  }
  function pine(x, y, z, snow = false) {
    at(x, y, z, () => {
      rect(-2, -20, 4, 20, '#483d47');
      for (let j = 0; j < 7; j++) {
        const a = 5 + j * 2.5;
        const b = -74 + j * 8;
        path('#15354a', 0, b, -a, b + 22, -a * 0.6, b + 21, -a * 0.8, b + 24, 0, b + 20, a * 0.7, b + 24, a * 0.6, b + 21, a, b + 22);
        if (snow) path(night ? '#7699b5' : '#e2f4ff', 0, b, -a * 0.76, b + 16, 0, b + 11, a * 0.74, b + 16);
      }
    });
  }
  function house(x, y, z, i) {
    at(x, y, z, () => {
      circle(1, 1, 49, '#1c385339', 6);
      rect(-29, -32, 62, 32, '#37415a');
      path(['#874345', '#394d66', '#aa7152'][i % 3], -29, 0, -29, -32, -9, -58, 10, -32, 10, 0);
      rect(16, -57, 6, 20, '#645052');
      path('#a6c6dd', -10, -62, 20, -62, 43, -29, 9, -29);
      path('#eefaff', -35, -30, -10, -64, 22, -64, 43, -29, 40, -30, 20, -58, -9, -57, -28, -30);
      rect(-14, -19, 10, 19, '#292e42');
      for (const [a, b] of [
        [-9, -33],
        [-22, -15],
        [2, -15],
        [22, -15],
      ]) {
        shine(a, b, 18, '#ffb956');
        rect(a - 4, b - 5, 8, 10, '#ffe7a0');
        line(a, b - 5, a, b + 5, '#715240');
        line(a - 4, b, a + 4, b, '#715240');
      }
    });
  }
  function flower(x, y, z, col, lotus = false) {
    at(x, y, z, () => {
      for (let j = 0; j < 8; j++) {
        const a = (j * pi) / 4;
        circle(sin(a) * 8, cos(a) * 8, lotus ? 4 : 5, col, lotus ? 10 : 6, -a);
      }
      circle(0, 0, 5, '#ffd469');
      circle(-1, -2, 2, '#ffefa9');
    });
  }
  function pet(x, y, t) {
    at(x, y, W < 540 ? 0.68 : 1, () => {
      const f = db.pet;
      const col = ['#faf1eb', '#81ca85', '#efb073'][f];
      circle(0, 3, 53, '#38553a66', 9);
      circle(0, -20, 23, col, 26);
      for (const a of [-1, 1]) {
        if (!f) {
          circle(a * 12, -74, 8, col, 25, a * 0.2);
          circle(a * 12, -74, 4, '#ffbcc9', 18, a * 0.2);
        } else if (f === 1) circle(a * 17, -64, 12, col);
        else path(col, a * 26, -51, a * 27, -80, a * 4, -59);
      }
      circle(0, -47, 32, col, 26);
      for (const a of [-1, 1]) {
        circle(a * 13, -49, 3, '#382d42', t % 4 < 0.15 ? 0.4 : 4);
        circle(a * 20, -43, 5, '#f79c99', 3);
        circle(a * 19, -4, 10, col, 6);
      }
      circle(0, -44, 2, '#683e48');
      line(-4, -39, 0, -37, '#663649', 1.5);
      line(0, -37, 4, -39, '#663649', 1.5);
      path('#fff4d2', -25, -25, 0, -19, 25, -25, 20, -5, 0, 0, -20, -5);
      line(0, -19, 0, 0, '#b89172');
    });
  }

  if (m < 3) {
    grad(
      ...(night
        ? ['#081535', m === 1 ? '#34366c' : '#195073', '#a2adcc']
        : sunset
          ? ['#613e7e', '#eb8a95', '#ffdb88']
          : ['#3c82c5', '#a4dafa', '#fef0ce'])
    );
    const sx = W * 0.71;
    shine(sx, 99, night ? 72 : 122, '#fff2b2');
    circle(sx, 99, night ? 11 : 19, '#fff7db');
    if (night) {
      for (let i = 0; i < W * 0.6; i++) circle(r() * W, r() * 205, r() * 1.05, '#ffffffae');
      if (m === 1) for (let i = 0; i < 1300; i++) {
        const x = r() * W;
        circle(x, 171 - (x / W) * 104 + (r() + r() - 1) * 56, r(), '#dfd4ff60');
      }
    } else {
      for (let i = 0; i < 10; i++) {
        const x = r() * W;
        const y = 60 + r() * 95;
        for (let j = 0; j < 6; j++) circle(x + j * 12, y, 12 + r() * 10, '#fff5ec35', r() * 10 + 4);
      }
    }
    for (let j = 0; j < 3; j++) {
      const p = [0, 310];
      for (let x = 0; x < W + 22; x += 20) {
        const y = 171 + j * 22 + sin(x * 0.019 + j) * 16 + cos(x * 0.008 + j) * 13 - r() * 10;
        p.push(x, y);
      }
      path(
        (night
          ? ['#435581', '#2b4168', '#152d4a']
          : sunset
            ? ['#bf7785', '#936984', '#504a69']
            : ['#8fb4d0', '#628db2', '#2a6188'])[j],
        ...p,
        W,
        310
      );
    }
    for (let x = 0; x < W; x += 6) pine(x, 235, r() * 0.52 + 0.18, m === 0);
    if (m === 0) {
      rect(0, 223, W, 100, night ? '#7295b8' : '#c4e1f7');
      for (let x = 0; x < W; x += 20) circle(x, 232 + sin(x / 67) * 6, 65, night ? '#81a4c6' : '#cee5f6', 12);
      for (let x = 36, i = 0; x < W; x += 80 + r() * 37, i++) house(x, 231 + r() * 13, 0.64 + r() * 0.39, i);
      for (let j = 0; j < 2; j++) circle(W * j, 335, W * 0.79, night ? ['#8aaccd', '#98b8d2'][j] : ['#dceffc', '#e8f6ff'][j], 83);
      for (const x of [10, 40, W - 9, W - 38]) pine(x, 290, 1 + r(), true);
      for (let x = 86; x < W - 30; x += 170) {
        rect(x, 227, 2, 37, '#20304a');
        shine(x, 230, 27);
        rect(x - 3, 225, 7, 10, '#fff6ca');
        path('#354357', x - 6, 225, x, 219, x + 6, 225);
        circle(x, 265, 22, '#fff1be55', 4);
      }
      const x = W * 0.773;
      pine(x, 282, 1.72, true);
      for (let j = 0; j < 7; j++) {
        const a = 7 + j * 4;
        for (let i = -a; i <= a; i += 6) {
          const y = 169 + j * 14 + 4 * cos((i / a) * 2);
          shine(x + i, y, 7);
          circle(x + i, y, 1.6, '#fff9be');
        }
      }
      for (let j = 0; j < 9; j++) {
        const a = x - 43 + j * 10;
        const b = 282 + r() * 6;
        rect(a, b - 10, 11, 10, ['#c4596c', '#4f91ab', '#e5a54f'][j % 3]);
        rect(a + 4, b - 10, 2, 10, '#ffeeae');
      }
      for (let i = 0; i < 220; i++) circle(W * r(), 233 + r() * 77, r() * 1.6, '#ffffff77');
    } else if (m === 1) {
      rect(0, 223, W, 90, night ? '#142548' : '#4183b2');
      for (let i = 0; i < 460; i++) {
        const x = r() * W;
        rect(x, 225 + r() * 85, 3 + r() * 35, 1, Math.abs(x - W * 0.7) < r() * 61 ? '#fff9ce88' : '#aaaaff38');
      }
      circle(0, 306, W * 0.36, '#0c1836', 54);
      for (let x = 0; x < W * 0.13; x += 12) pine(x, 265, r() + 0.5);
      const a = W * 0.22;
      shine(a, 254, 56, '#ffaf59');
      path('#f5ad63', a - 25, 265, a, 231, a + 26, 265);
      path('#813e41', a - 8, 265, a, 238, a + 8, 265);
    } else {
      for (let i = 0; i < 4; i++) circle(W * (i % 2), 330, W * 0.89, ['#89aa73', '#76a378', '#4c8964', '#34705b'][i], 135 - i * 15);
      house(W * 0.55, 224, 0.55, 2);
      for (let i = 0; i < 350; i++) {
        const x = r() * W;
        const y = 241 + r() * 74;
        line(x, y, x + 2, y - 6, '#a8cc7955');
        if (i % 3 === 0) circle(x, y, 1.4, '#ffdfb2');
      }
    }
  } else {
    grad(...(m === 3 ? ['#071733', '#125376', '#143553'] : night ? ['#101934', '#144a58', '#0b303d'] : ['#154459', '#387f87', '#14445c']));
    for (let i = 0; i < 19; i++) {
      const x = r() * W;
      path('#abfaff07', x, 0, x + r() * 92, 0, x - 110, 310, x - 270, 310);
    }
    for (let i = 0; i < W / 9; i++) {
      const x = r() * W;
      const y = r() * 310;
      if (m === 4 && (y > 210 || y < 45)) {
        const a = r() * 19 + 7;
        circle(x, y, a, '#123b41', a * 0.8);
        circle(x, y - 3, a, '#367568', a * 0.8);
        path('#164650', x, y, x + a, y - 5, x + a, y + 6);
      } else if (m === 3) {
        circle(x, 290 + r() * 30, r() * 45 + 8, '#152744', 22);
        for (let j = 0; j < 4; j++) {
          const b = x + j * 5;
          const a = 277 - r() * 48;
          line(x, 293, b, a, '#a6507555', 4);
          circle(b, a, 3, '#f4a0ae88');
        }
      }
    }
  }

  if (m === 0) {
    for (const X of [W * 0.21, W * 0.49]) {
      at(X, 275, 0.78, () => {
        circle(0, -13, 13, '#885a42', 6);
        circle(11, -21, 4, '#865239', 10, -0.5);
        circle(16, -28, 6, '#94634b', 4);
        for (const j of [-9, -5, 6, 10]) line(j, -11, j - 2, 0, '#674535', 2);
        line(14, -29, 10, -39, '#69402a', 2);
        line(12, -33, 7, -35, '#69402a');
        circle(18, -29, 1, '#231d25');
      });
    }
  }

  c = el.getContext('2d');
  const snow = seq(135).map(() => [r() * W, r() * 310, r() * 1.8 + 0.3]);
  const moving = db.motion && !matchMedia('(prefers-reduced-motion: reduce)').matches;

  function animate(now) {
    if (moving) frame = requestAnimationFrame(animate);
    if (now - last < 33) return;
    last = now;
    const t = moving ? now / 1000 + 1 : 3;
    c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    c.drawImage(bg, 0, 0, W, 310);

    if (m === 0) {
      for (const [x, y, z] of snow) circle((x + W + sin(y + t * 0.7) * 8) % W, (y + t * z * 10) % 310, z, '#ffffffac');
      const a = W * 0.773;
      shine(a, 151, 18 + num(date) * 3 + sin(t * 3) * 4);
      star(a, 151, num(date) === hs.length ? 17 + sin(t * 4) * 3 : 9, '#fff9bc');
    }
    if (m === 1) {
      const x = (t % 9) * W * 0.65;
      line(x - 72, 28 + x * 0.14 - 21, x, 28 + x * 0.14, '#ffffff88', 1.5);
      star(x, 28 + x * 0.14, 4, 'white');
    }
    if (m === 2) {
      const x = W * 0.58 + sin(t * 0.4) * 18;
      const y = (isCompact ? 132 : 152) - pct(complete(tasks(date)), tasks(date).length) * (isCompact ? 0.5 : 0.82) + sin(t) * 5;
      circle(x, y, 16, '#f5996a', 19);
      circle(x, y, 8, '#ffe3a7', 19);
      line(x - 10, y + 15, x - 4, y + 27, 'white');
      line(x + 10, y + 15, x + 4, y + 27, 'white');
      rect(x - 5, y + 26, 10, 7, '#906042');
    }
    if (m >= 3) {
      if (night) rect(0, 0, W, 310, '#03042d36');
      if (sunset) rect(0, 0, W, 310, '#ec88622b');
      for (let i = 0; i < 9; i++) {
        const a = i % 2 ? 1 : -1;
        let x = ((i * 153 + t * 26) % (W + 100)) - 50;
        const y = 115 + i * 21 + sin(t + i) * 25;
        if (a < 0) x = W - x;
        at(
          x,
          y,
          0.6 + i * 0.049,
          () => {
            c.scale(a, 1);
            const col = i % 2 ? '#ffd693' : '#f3f2da';
            path(col, -12, 0, -27, -8 + sin(t * 6) * 4, -23, 0, -28, 8 + sin(t * 6) * 4);
            circle(0, 0, 18, col, 7);
            circle(5, 0, 6, '#ea7745');
            circle(12, -2, 1.5, '#263247');
            circle(-8, -1, 3, '#e18c50');
          },
          cos(t + i) * 0.25 * a
        );
      }
      for (let i = 0; i < 30; i++) {
        c.strokeStyle = '#aeffff4a';
        c.lineWidth = 1;
        c.beginPath();
        c.arc((i * 93 + sin(i + t) * 5) % W, 310 - ((i * 27 + t * 13) % 310), (i % 5) + 1, 0, T);
        c.stroke();
      }
    }

    if (m === 2) {
      pet(W * 0.88, isPublicHero ? 266 : isCompact ? 236 : 244, t);
    }

    if (isPublicHero) return;

    // Always render interactive habit lights/stars/flowers/pearls/lotuses in ONE single row
    // matching the desktop layout from left to right.
    dots = [];
    const cols = Math.max(1, hs.length);
    hs.forEach((h, i) => {
      const u = (i + 0.5) / cols;
      const x = W * (0.04 + u * (m === 2 ? 0.74 : 0.92));
      const y = m === 2
        ? (isCompact ? 222 : 240)
        : m === 0
          ? 146 + (isCompact ? 18 : 22) * sin(u * pi)
          : 164 + sin(i * 3.8 + t * 0.65) * (isCompact ? 9 : 12);
      const on = done(h, curDay);
      const col = colors[i % 8];
      const spacing = (W * (m === 2 ? 0.74 : 0.92)) / cols;
      const z = Math.min(1, Math.max(0.46, spacing / 38)) * (on && h.id === selected ? (moving ? Math.min(1, (now - start) / 520 + 0.1) : 1) : 1);
      dots.push([x, y, h]);
      if ((m === 0 || m === 1) && i % cols) {
        const [a, b] = dots[i - 1];
        line(a, b - (m ? 0 : 21), x, y - (m ? 0 : 21), '#fff7dd88');
        if (!m) {
          for (let j = 1; j < 8; j++) {
            const X = a + ((x - a) * j) / 8;
            const Y = b + ((y - b) * j) / 8 - 21;
            shine(X, Y, 6);
            circle(X, Y, 1.4, '#fffedf');
          }
        }
      }
      if (on) shine(x, y, 34 + sin(i + t * 2) * 4, col);
      at(x, y, z, () => {
        if (m === 0) {
          line(0, -21, 0, -10, '#ffe6ad');
          rect(-4, -14, 8, 6, '#e2be78');
          const g = c.createRadialGradient(-4, -5, 0, 0, 0, 12);
          g.addColorStop(0, '#fff');
          g.addColorStop(0.45, on ? col : '#8ea4bf');
          g.addColorStop(1, on ? '#ffe3a0' : '#3e5775');
          circle(0, 0, 11, g);
          line(-10, 2, 10, 2, '#ffefc8', 2);
          star(0, 0, 5, '#fff8db');
        }
        if (m === 1) {
          if (on) shine(0, 0, 25);
          star(0, 0, on ? 15 : 8, on ? '#fffbd4' : '#b1bddb');
        }
        if (m === 2) {
          line(0, 25, 0, 0, '#76c685', 3);
          circle(7, 15, 9, '#82ce75', 4, -0.6);
          circle(-7, 19, 9, '#69b369', 4, 0.6);
          if (on) flower(0, 0, 1, col);
          else circle(0, 0, 5, '#bada8a', 8);
        }
        if (m === 3) {
          circle(0, 7, 21, '#cb9ab6', 10);
          for (let j = -2; j <= 2; j++) circle(j * 6, 5, 5, '#f1c5ce', 9, -j * 0.3);
          circle(0, -4, 12, on ? '#fff8e6' : '#6486a1');
          circle(-4, -8, 4, '#ffffff99');
        }
        if (m === 4) {
          circle(0, 0, 23, '#39816e', 18);
          if (on) flower(0, 0, 1, col, true);
          else circle(0, -3, 6, '#a7c697', 11);
          c.strokeStyle = '#bcffff55';
          c.beginPath();
          c.ellipse(0, 0, 23 + ((t * 9) % 22), 18 + ((t * 9) % 22), 0, 0, T);
          c.stroke();
        }
      });
    });
  }

  animate(start);
  el.onpointermove = (e) => {
    if (PUBLIC_VIEWS.has(view)) return;
    const x = e.offsetX / scale;
    const y = e.offsetY / scale;
    const a = dots.find(([u, v]) => Math.hypot(x - u, y - v) < 21);
    el.style.cursor = a ? 'pointer' : 'default';
    if (hint) {
      hint.hidden = !a;
      if (a) {
        hint.textContent = `${a[2].name} · ${done(a[2], curDay) ? 'Done' : 'Open'}`;
        hint.style.left = `${Math.min(w - 74, Math.max(74, x * scale))}px`;
        hint.style.top = `${y * scale}px`;
      }
    }
  };
  el.onpointerleave = () => {
    if (hint) hint.hidden = true;
  };
  el.onclick = (e) => {
    if (PUBLIC_VIEWS.has(view)) return;
    const a = dots.find(([u, v]) => Math.hypot(e.offsetX / scale - u, e.offsetY / scale - v) < 21);
    if (a) flip(a[2].id);
  };
}

// Expose only required UI callbacks to inline handlers in preserved templates
Object.assign(window, {
  $,
  go,
  goCurrentView,
  navAuth,
  setScene,
  pickSceneFromModal,
  setLight,
  setMotion,
  setSettingsTab,
  toggleRail,
  toggleDrawer,
  closeDrawer,
  openScenePicker,
  openAppearanceSettings,
  setLaunch,
  setDayField,
  shift,
  quick,
  edit,
  removeItem,
  toggle,
  step,
  moveItemToToday,
  habitEdit,
  archive,
  flip,
  setHabitFilter,
  startHabitTimer,
  openHabitLink,
  syncHabitEditFields,
  setHabitTimerMins,
  toggleHabitTimer,
  completeHabitFromTimer,
  drink,
  rest,
  updateJournalNote,
  saveJournalClick,
  refreshNote,
  historyList,
  printNote,
  setMood,
  updateEnergy,
  updateGoodThing,
  book,
  updateBookNote,
  finishCurrentBook,
  readPage,
  setBreathMins,
  startBreath,
  updateReview,
  backup,
  restore,
  customize,
  setTheme,
  cycleLight,
  toggleDark,
  setup,
  setupDraftPick,
  setupToggleHabit,
  setupAddCustomHabit,
  setupAdjust,
  finishSetup,
  searchAll,
  findAll,
  goalFrom,
  closePop,
  enterGuestMode,
  doLogout,
  doResendVerification,
  manualSyncNow,
  manualMigration,
  openConflicts,
  doAccountExport,
  openDeleteAccountModal,
  openPrivacy,
  openTerms,
  installPwaApp,
  openIosInstallGuide,
  save,
  commit,
  render,
  today,
});

// Real live getters (Object.assign copies values instead of getter descriptors!)
Object.defineProperties(window, {
  day: { get: () => day, configurable: true },
  db: { get: () => db, configurable: true },
  view: { get: () => view, configurable: true },
});

window.addEventListener('resize', () => {
  if ($('art')) startArt();
});

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (view === 'Customize') render();
});

window.addEventListener('appinstalled', () => {
  pwaInstalled = true;
  deferredInstallPrompt = null;
  if (view === 'Customize') render();
});

window.addEventListener('popstate', (e) => {
  handlingPopState = true;
  try {
    const m = $('modal');
    if (m?.open) {
      closePop();
      return;
    }
    if ($('side')?.classList.contains('open')) {
      closeDrawer();
      return;
    }
    const target = e.state?.daynouraView;
    if (target && !PUBLIC_VIEWS.has(target) && isProtectedAccessAllowed()) {
      view = target;
      if (safeDate(e.state?.date)) date = e.state.date;
      render();
      return;
    }
    if (!PUBLIC_VIEWS.has(view) && view !== 'Today' && isProtectedAccessAllowed()) {
      view = 'Today';
      render();
    }
  } finally {
    handlingPopState = false;
  }
});

window.addEventListener('online', () => {
  syncOfflineBar();
  if (currentUser) {
    flushSyncQueue(currentScope(), currentUser.id, () => db).catch(() => {});
  } else {
    syncState = { ...syncState, status: 'Saved locally' };
    const pill = $('syncPill');
    if (pill) pill.textContent = formatSyncLabel(syncState);
  }
});

window.addEventListener('offline', () => {
  syncOfflineBar();
  syncState = { ...syncState, status: 'Offline' };
  const pill = $('syncPill');
  if (pill) {
    pill.textContent = 'Offline';
    pill.className = syncStatusClass('Offline');
  }
});

// ============================================================================
// Bootstrap
// ============================================================================
async function bootstrap() {
  syncOfflineBar();
  const dismissBtn = $('remindDismiss');
  if (dismissBtn) dismissBtn.onclick = () => ($('remind').hidden = true);

  // Honor Android/PWA shortcut deep link (?view=Today|Library|Sleep)
  let requestedShortcut = '';
  try {
    const qp = new URLSearchParams(window.location.search).get('view') || '';
    if (['Today', 'Library', 'Sleep'].includes(qp)) requestedShortcut = qp;
  } catch {
    requestedShortcut = '';
  }

  // Load guest theme preference immediately so the landing page feels warm & personalized
  const legacy = readLegacyLocalData();
  if (legacy) {
    db = legacy;
  } else {
    const cachedGuest = await loadLocalState('guest');
    if (cachedGuest?.data && validatePlannerData(cachedGuest.data)) {
      db = cachedGuest.data;
    }
  }

  // Detect Supabase password recovery links cleanly before stripping URL hash tokens
  if (typeof window !== 'undefined' && /type=recovery/.test(window.location.hash)) {
    recoveryMode = true;
  }

  if (isSupabaseConfigured) {
    subscribeAuthChanges(async (event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        recoveryMode = true;
        currentSession = session;
        currentUser = session?.user || null;
        view = 'ResetPassword';
        render();
        return;
      }
      if (event === 'SIGNED_OUT') {
        currentSession = null;
        currentUser = null;
        userProfile = null;
        if (!guestMode) {
          db = createDefaultPlannerState();
          view = 'Landing';
          render();
        }
      }
    });

    const session = await getCurrentSession();
    clearSensitiveUrlState();
    if (session) {
      await handleAuthenticatedSession(session);
      if (requestedShortcut && !PUBLIC_VIEWS.has(view)) {
        view = requestedShortcut;
        render();
      }
    } else {
      view = recoveryMode ? 'ResetPassword' : 'Landing';
      render();
    }
  } else {
    view = 'Landing';
    render();
  }

  // Register offline static shell service worker in production over HTTPS/localhost
  if (import.meta.env.PROD && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

bootstrap();
