import * as webjsx from 'webjsx';
import { Dropdown } from 'ds/components/overlay-primitives.js';
import { Btn, Icon } from 'ds/components/shell.js';
import { state, setTheme, openModal, closeModal } from '../state.js';
import { doLogout, doLogoutEverywhere } from '../auth.js';
import { toast, failMsg } from '../toasts.js';
import { Dialog } from './dialog-shell.js';
import { openFeedback } from './feedback-dialog.js';
import { enablePush, pushSupported } from '../push.js';
import { word } from '../words.js';
import { applyTheme as applyKitTheme } from 'ds/theme.js';
const h = webjsx.createElement;

export function applyTheme(t) {
  document.documentElement.dataset.caseyTheme = t;
  document.body.dataset.theme = t;
  const appEl = document.getElementById('app');
  if (appEl) appEl.dataset.theme = t;
  setTheme(t);
  applyKitTheme(t === '__CASEY_THEME_DARK__' ? 'ink' : 'paper');
}

export function chooseTheme(t) {
  try { localStorage.casey_theme = t; } catch {  }
  applyTheme(t);
}

const LEGACY_THEME = __CASEY_THEME_LEGACY__;

export function systemTheme() {
  try { return matchMedia('(prefers-color-scheme: dark)').matches ? '__CASEY_THEME_DARK__' : '__CASEY_THEME_LIGHT__'; }
  catch { return '__CASEY_THEME_LIGHT__'; }
}

export function storedTheme() {
  let saved = null;
  try { saved = localStorage.casey_theme; } catch {  }
  if (!saved) return null;
  return LEGACY_THEME[saved] || saved;
}

export function initTheme() {
  const chosen = storedTheme();
  applyTheme(chosen || systemTheme());
  try {
    matchMedia('(prefers-color-scheme: dark)')
      .addEventListener('change', () => { if (!storedTheme()) applyTheme(systemTheme()); });
  } catch {  }
}

async function turnOnNotifications() {
  try {
    const out = await enablePush();
    toast(out.ok ? word('ui.account_menu_notifications_on') : word('ui.account_menu_notifications_off'), out.ok ? undefined : 'err');
  } catch (e) {
    toast(await failMsg(e, word('ui.account_menu_notifications_off')), 'err');
  }
}

function openLogoutEverywhereConfirm() { openModal('confirm-logout-everywhere'); }
function closeLogoutEverywhereConfirm() { closeModal(); }

async function confirmLogoutEverywhere() {
  try {
    await doLogoutEverywhere();
    toast(word('ui.account_menu_logged_out_others'));
  } catch (e) {
    toast(await failMsg(e, word('ui.account_menu_others_not_signed_out')), 'err');
  }
  closeLogoutEverywhereConfirm();
}

export function LogoutEverywhereConfirmDialog() {
  return Dialog({
    open: state.activeModal === 'confirm-logout-everywhere',
    title: word('ui.account_menu_logout_all_title'),
    onClose: closeLogoutEverywhereConfirm,
    children: [
      h('p', { key: 'p' }, word('ui.account_menu_logout_all_body')),
      h('div', { key: 'row', class: 'ds-dialog-actions' },
        Btn({ variant: 'ghost', onClick: closeLogoutEverywhereConfirm, children: word('ui.account_menu_cancel') }),
        Btn({ variant: 'danger', onClick: confirmLogoutEverywhere, children: word('ui.account_menu_logout_all') })
      ),
    ],
  });
}

function initialsOf(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const letters = words.length > 1 ? [words[0], words[1]].map((w) => Array.from(w)[0]) : Array.from(words[0]).slice(0, 2);
  return letters.join('').toUpperCase();
}

export function AccountMenu() {
  const label = state.currentUser ? (state.currentUser.display_name || state.currentUser.username) : word('ui.account_menu_account');
  const items = [
    { id: 'account-name', label, glyph: Icon('members', { size: 14 }), disabled: true },
    { separator: true },
    { id: 'theme', label: state.theme === '__CASEY_THEME_LIGHT__' ? word('ui.account_menu_theme_dark') : word('ui.account_menu_theme_light'), glyph: Icon(state.theme === '__CASEY_THEME_LIGHT__' ? 'moon' : 'sun', { size: 14 }) },
    { id: 'help', label: word('ui.account_menu_help'), glyph: Icon('help', { size: 14 }) },
    { id: 'feedback', label: word('ui.account_menu_feedback'), glyph: Icon('thread', { size: 14 }) },
    ...(pushSupported() ? [{ id: 'notifications', label: word('ui.account_menu_notifications'), glyph: Icon('megaphone', { size: 14 }) }] : []),
    { separator: true },
    { id: 'logout', label: word('ui.account_menu_logout') },
    { id: 'logout-everywhere', label: word('ui.account_menu_logout_all'), danger: true },
  ];
  const onSelect = (id) => {
    if (id === 'theme') chooseTheme(state.theme === '__CASEY_THEME_LIGHT__' ? '__CASEY_THEME_DARK__' : '__CASEY_THEME_LIGHT__');
    else if (id === 'help') openModal('help');
    else if (id === 'feedback') openFeedback();
    else if (id === 'notifications') turnOnNotifications();
    else if (id === 'logout') doLogout();
    else if (id === 'logout-everywhere') openLogoutEverywhereConfirm();
  };
  return Dropdown({
    ariaLabel: word('ui.account_menu_aria'),
    trigger: () => [Icon('members', { size: 16 }), h('span', { class: 'ds-account-name', 'aria-hidden': 'true' }, label), h('span', { class: 'ds-account-chip', title: label, 'aria-hidden': 'true' }, initialsOf(label)), h('span', { class: 'ds-sr-only' }, label)],
    items,
    onSelect,
  });
}
