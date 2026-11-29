import { waitForOverlayEntry } from "../support/overlay-motion.mjs";
import { expect } from "@playwright/test";

export async function enterUsername(page, username) {
  await page.getByTestId("account-dialog").getByLabel("Username", { exact: true }).fill(username);
}

export async function revealAccountEntry(page) {
  // A viewport change can replace the desktop header with the mobile menu.
  // Observe the same published layout across two paint frames before choosing
  // a control, so callers never retain the element a pending resize will detach.
  await expect.poll(() => page.evaluate(async () => {
    const app = document.querySelector('#app');
    const mode = app?.getAttribute('data-shell-layout-mode');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!mode || app?.getAttribute('data-shell-layout-mode') !== mode) return false;
    const narrow = mode === 'narrow';
    const desktop = document.querySelector('[data-action="account-open"]:not([data-header-menu-close])');
    const toggle = document.querySelector('[data-action="toggle-header-menu"]');
    return narrow ? !desktop && Boolean(toggle) : Boolean(desktop);
  })).toBe(true);
  const desktopEntry = page.locator('[data-action="account-open"]:not([data-header-menu-close])');
  if (await desktopEntry.isVisible()) return desktopEntry;
  await page.getByRole("button", {name:"Open navigation menu", exact:true}).click();
  const menuEntry = page.locator('[data-action="account-open"][data-header-menu-close="true"][tabindex="0"]');
  await expect(menuEntry).toBeVisible();
  return menuEntry;
}

export async function waitForAccountStartup(page) {
  await expect(page.getByTestId("home-create-game")).toBeVisible();
  await waitForShellStartup(page);
}

async function waitForShellStartup(page) {
  await expect(page.locator('.shell-header')).toBeVisible();
  // Read one DOM state. Separate locator calls can straddle the transition
  // from Connecting to retry and falsely observe both indicators as absent.
  await expect.poll(() => page.evaluate(() => ({
    header: Boolean(document.querySelector('.shell-header')),
    retry: Boolean(document.querySelector('[data-action="retry-account-startup"]')),
    connecting: [...document.querySelectorAll('[role="status"]')].some(node => /^Connecting$/.test(node.textContent.trim())),
  }))).toEqual({ header: true, retry: false, connecting: false });
}

// Coexistence never turns guest play into an implicit account gate. Enter the
// separate account mode explicitly so signed-out game creation stays guest-owned.
export async function openPlaySignIn(page) {
  const inviteClose=page.getByRole("button",{name:"Close invite",exact:true});
  if(await inviteClose.isVisible())await inviteClose.click();
  await waitForShellStartup(page);
  await (await revealAccountEntry(page)).click();
  await expect(page.getByTestId("account-dialog")).toBeVisible();
  await waitForOverlayEntry(page.getByTestId("account-dialog"));
}

export async function signOutAndOpenSignIn(page) {
  await page.getByTestId("account-dialog").getByRole("button", { name: "Sign out", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("righelt.account.logout-pending.v1"))).toBeNull();
  await openPlaySignIn(page);
}

// Authentication and game creation are separate coexistence decisions. Older
// account journeys still use this helper for their Friend-game continuation,
// so explicitly choose the account-owned Friend action after authentication.
export async function waitForFriendIntroduction(page) {
  const story=page.getByRole('dialog',{name:'Friend',exact:true});
  const continuationError = page.getByTestId('account-continuation-error');
  if (!await story.or(continuationError).first().isVisible()) {
    await waitForAccountStartup(page);
    await page.getByTestId('home-create-game').click();
  }
  await expect(story.or(continuationError).first()).toBeVisible();
  // Authentication already succeeded. This explicit action retries only page
  // reads and resumes the saved intent, never another credential submission.
  if (await continuationError.isVisible()) await continuationError.getByRole('button',{name:'Try again',exact:true}).click();
  await expect(story).toBeVisible();
  return story;
}
export async function continueFriendIntroduction(page, {play = true, expectedRole = 'Guest'} = {}) {
  const story=await waitForFriendIntroduction(page);
  if (!play) {await story.getByRole('button',{name:'Close opponent story',exact:true}).click();return;}
  await story.getByRole('button',{name:'Start a friend game',exact:true}).click();
  await expect(page).toHaveURL(/#\/game\//);
  await expect(page.getByTestId('game-role')).toContainText(expectedRole);
  await page.getByRole('button',{name:'Close invite',exact:true}).click();
}
