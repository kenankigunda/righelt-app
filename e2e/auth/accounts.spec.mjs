import { fulfillHeldContinuationRead, controlledContinuationReadCompleted } from "../support/held-continuation-read.mjs";
import {AUTH_CONTROL_ORIGIN} from "./fixture.mjs";
import { continueFriendIntroduction, waitForFriendIntroduction, enterUsername, openPlaySignIn, waitForAccountStartup, signOutAndOpenSignIn } from "./helpers.mjs";
import { profileLayoutDisplayName, sampleParticipantGeometry } from "../support/profile-layout.mjs";
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { AUTH_REQUEST_HEADER, AUTH_PROTOCOL_HEADER, AUTH_PROTOCOL_VERSION, SESSION_CONTEXT_HEADER } from "../../packages/shared-types/src/auth-policy.js";
import { getHistoryMoveCount, submitPlayableAction, switchGamePanel } from "../support/app.mjs";
import { passwordSessionResourcesFixture } from "../support/password-session-resources.mjs";

const password = "A long browser test password 482";
const replacement = "A different browser test password 963";
const dialog = page => page.getByTestId("account-dialog");
const uniqueName = () => `User_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const control = async action => {
  const response = await fetch(`${AUTH_CONTROL_ORIGIN}/${action}`, { method: "POST" });
  expect(response.status).toBe(200);
};
test.beforeEach(async () => control("reset-limits"));
const passwordSessionTest = test.extend({passwordSessionResources: passwordSessionResourcesFixture});
async function openRecoveredFriendChoice(page) {
  const choice=page.locator('[data-testid="home-create-game"][data-action="create-game"]').first();
  await expect(choice).toBeVisible();await expect(choice).toBeEnabled();
  await choice.click();
  await expect(page.getByRole('button',{name:'Start a friend game',exact:true})).toBeVisible();
}
async function register(page, username, { gate = false, readRecovery = false } = {}) {
  await page.goto("/");
  await waitForAccountStartup(page);
  await openPlaySignIn(page);
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "Create account", exact: true }).click();
  await enterUsername(page, username);
  await dialog(page).getByLabel("Password", { exact: true }).fill(password);
  let registrationStarted=false,recoveryObserved=false,recoveredReadComplete=false;
  const recoveryReads=new WeakSet();
  const trackRead=request=>{
    const url=new URL(request.url());
    if(request.method()==='POST'&&url.pathname==='/api/auth/register')registrationStarted=true;
    if(registrationStarted&&request.method()==='GET'&&url.pathname==='/api/shell/games'&&url.searchParams.get('section')==='other')recoveryReads.add(request);
  };
  const failedRead=request=>{if(recoveryReads.has(request))recoveryObserved=true;};
  const settledRead=response=>{
    if(!recoveryReads.has(response.request()))return;
    if(readRecovery.request){
      void controlledContinuationReadCompleted(response,readRecovery.request()).then(complete=>{if(complete)recoveredReadComplete=true;}).catch(()=>{});
      return;
    }
    if(!response.ok()){recoveryObserved=true;return;}
    void response.finished().then(async error=>{if(!error&&(await response.json()).ok!==false)recoveredReadComplete=true;}).catch(()=>{});
  };
  if(readRecovery){page.on('request',trackRead);page.on('requestfailed',failedRead);page.on('response',settledRead);}
  try{
    await dialog(page).getByRole("button", { name: "Create account & continue", exact: true }).click();
    await expect(dialog(page)).not.toBeVisible();
    if(readRecovery){
      if(readRecovery.released)await readRecovery.released;
      await expect.poll(()=>({recoveryObserved,recoveredReadComplete})).toEqual({recoveryObserved:true,recoveredReadComplete:true});
      await openRecoveredFriendChoice(page);
    } else await waitForFriendIntroduction(page);
  }finally{if(readRecovery){page.off('request',trackRead);page.off('requestfailed',failedRead);page.off('response',settledRead);}}
  const play = page.getByRole("button", { name: "Start a friend game", exact: true });
  const retry = page.locator('[data-action="retry-account-continuation"]');
  await expect(play.or(retry)).toBeVisible();
  // A failed post-auth read retains the original play choice. Use its explicit
  // recovery once, without registering again or choosing a replacement game.
  if (await retry.isVisible()) {
    await expect(page.getByTestId("account-continuation-error").locator(":scope > p")).toHaveText("We couldn’t finish loading. Please try again.");
    await retry.click();
  }
  // The game URL and Player 1 role are optimistic. Finish the real creation
  // before a caller can navigate away and cancel its pending mutation.
  await expect(play).toBeVisible();
  await expect(play).toBeEnabled();
  const [creation] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST"
      && new URL(response.url()).pathname === "/api/shell/games", { timeout: 10000 }),
    play.click(),
  ]);
  expect(creation.status()).toBe(200);
  const { game } = await creation.json();
  const requestedId = creation.request().postDataJSON().gameId;
  expect(requestedId).toBeTruthy();
  expect(game.id).toBe(requestedId);
  await expect(page).toHaveURL(new RegExp(`#/game/${encodeURIComponent(game.id)}(?:\\?|$)`));
  if (gate) {
    await expect(page).toHaveURL(/#\/game\//);
    await expect(page.getByTestId("game-role")).toContainText(username);
    await page.getByRole("button",{name:"Close invite",exact:true}).click();
  } else {
    await expect(page).toHaveURL(/#\/game\//);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
  }
}
async function signIn(page, username, secret = password) {
  const fromHome=!new URL(page.url()).hash.startsWith("#/game/");
  await openPlaySignIn(page);
  await enterUsername(page, username);
  await dialog(page).getByLabel("Password", { exact: true }).fill(secret);
  await dialog(page).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  if(fromHome)await continueFriendIntroduction(page,{play:false});
}

test("registration helper does not return home when game creation fails", async ({ page }) => {
  let release, started, creates = 0, homeNavigations = 0;
  const held = new Promise(resolve => { release = resolve; });
  const creationStarted = new Promise(resolve => { started = resolve; });
  const navigated = frame => {
    if (frame !== page.mainFrame()) return;
    const url = new URL(frame.url());
    if (url.pathname === "/" && !url.hash) homeNavigations++;
  };
  page.on("framenavigated", navigated);
  // Fail one native creation before it reaches the server. The optimistic
  // game URL must not let registration return home without a confirmed game.
  await page.route("**/api/shell/games", async route => {
    if (route.request().method() !== "POST") return route.continue();
    creates++;
    started();
    await held;
    await route.abort("aborted");
  });
  const username=uniqueName();
  const registration = register(page, username).then(
    () => ({}), error => ({ error }),
  );
  const stoppedEarly = registration.then(outcome => {
    throw outcome.error ?? new Error("Registration returned before game creation was released");
  });
  stoppedEarly.catch(() => {});
  try {
    await Promise.race([creationStarted, stoppedEarly]);
    await Promise.race([
      expect(page.getByTestId("game-role")).toContainText(username),
      stoppedEarly,
    ]);
    expect(creates).toBe(1);
    release();
    const outcome = await registration;
    expect(outcome.error).toBeTruthy();
    expect(creates).toBe(1);
    expect(homeNavigations).toBe(1);
    await expect(page).toHaveURL(/#\/game\//);
  } finally {
    release();
    await registration;
    await page.unrouteAll({ behavior: "wait" });
    page.off("framenavigated", navigated);
  }
});

test("registration helper waits for a failed bootstrap retry before submitting", async ({ page }) => {
  let bootstrapRequests = 0, registerRequests = 0, release, retryStarted;
  const held = new Promise(resolve => { release = resolve; });
  const retry = new Promise(resolve => { retryStarted = resolve; });
  await page.route("**/api/shell/bootstrap", async route => {
    if (++bootstrapRequests === 1) {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: "local_api_unavailable" }) });
      return;
    }
    retryStarted();
    await held;
    await route.continue();
  });
  await page.route("**/api/auth/register", async route => {
    registerRequests++;
    await route.continue();
  });
  // Capture rejection immediately, including when demonstrating the old race.
  const username=uniqueName();
  const registration = register(page, username, { gate: true }).then(value => ({ value }), error => ({ error }));
  try {
    await retry;
    await expect(page.getByTestId("home-create-game")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).not.toBeVisible();
    await expect(dialog(page)).not.toBeVisible();
    expect(registerRequests).toBe(0);
    release();
    const outcome = await registration;
    if (outcome.error) throw outcome.error;
    expect(registerRequests).toBe(1);
    await expect(page.getByTestId("game-role")).toContainText(username);
  } finally {
    release();
    await registration;
    await page.unrouteAll({ behavior: "wait" });
  }
});
test("registration helper retries one failed continuation read without repeating account or game creation", async ({ page }) => {
  let registrations = 0, creates = 0, failedReads = 0, retriedReads = 0, release, failed, retryRequest;
  const held = new Promise(resolve => { release = resolve; });
  const readFailed = new Promise(resolve => { failed = resolve; });
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path === "/api/auth/register") registrations++;
    if (request.method() === "POST" && path === "/api/shell/games") creates++;
  });
  await page.route("**/api/shell/games?**", async route => {
    if (registrations && new URL(route.request().url()).searchParams.get("section") === "other") {
      if (!failedReads) {
        failedReads++;
        await route.abort("connectionreset");
        failed();
        return;
      }
      retriedReads++;
      if(retriedReads!==1)throw new Error("Unexpected second continuation retry");
      retryRequest=route.request();
      await fulfillHeldContinuationRead(route,{request:retryRequest,released:held});
      return;
    }
    await route.continue();
  });
  const username=uniqueName();
  const registration = register(page, username, { gate: true, readRecovery: {released:held,request:()=>retryRequest} }).then(value => ({ value }), error => ({ error }));
  const stoppedBeforeRetry = registration.then(outcome => {
    throw outcome.error ?? new Error("Registration completed before the held continuation retry");
  });
  try {
    // Navigation and registration have their own waits. Start this assertion's
    // existing budget only after the failure whose recovery it measures.
    await Promise.race([readFailed, stoppedBeforeRetry]);
    await Promise.race([expect.poll(() => retriedReads).toBe(1), stoppedBeforeRetry]);
    expect(registrations).toBe(1);
    expect(creates).toBe(0);
    await expect(page.getByRole("button", { name: "Start a friend game", exact: true })).not.toBeVisible();
    release();
    const outcome = await registration;
    if (outcome.error) throw outcome.error;
    expect(failedReads).toBe(1);
    expect(retriedReads).toBe(1);
    expect(registrations).toBe(1);
    expect(creates).toBe(1);
    await expect(page.getByTestId("game-role")).toContainText(username);
  } finally {
    release();
    await registration;
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("failed page reads after registration preserve the original action and resolved diagnostics", async ({page}) => {
  let registered = false, failedReads = 0, registrations = 0, creates = 0;
  page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/shell/games')creates++;});
  await page.route('**/api/auth/register', async route => {
    registrations++;
    const response = await route.fetch();
    registered = response.ok();
    await route.fulfill({response});
  });
  await page.route('**/api/shell/games?**', async route => {
    if (registered && failedReads < 2 && new URL(route.request().url()).searchParams.get('section') === 'other') {
      failedReads++;
      await route.fulfill({status:503,contentType:'application/json',headers:{'X-Righelt-Server-Build':'continuation-test-build'},body:JSON.stringify({ok:false,error:'local_api_unavailable'})});
    } else await route.continue();
  });
  await page.goto('/');
  await openPlaySignIn(page);
  await dialog(page).getByRole('button',{name:'Create account',exact:true}).click();
  const username = uniqueName();
  await enterUsername(page,username);
  await dialog(page).getByLabel('Password',{exact:true}).fill(password);
  await dialog(page).getByRole('button',{name:'Create account & continue',exact:true}).click();
  const error = page.getByTestId('account-continuation-error');
  await expect(error).toContainText('We couldn’t finish loading. Please try again.');
  await expect(dialog(page)).not.toBeVisible();
  expect(failedReads).toBe(2);expect(creates).toBe(0);
  const session = await page.evaluate(async () => (await (await fetch('/api/auth/session')).json()).contextId);
  expect(session).toBeTruthy();
  await error.getByRole('button',{name:'Show diagnostic details',exact:true}).click();
  const report = page.locator('.issue-diagnostic').filter({has:page.locator('.issue-details')});
  await expect(report).toContainText('route_read_failed');
  await expect(report).toContainText('503');
  await expect(report).toContainText('continuation-test-build');
  await expect(report).toContainText(/"requestId": "[0-9a-f-]{36}"/);
  await expect(report).toContainText('durationMs');
  const incident = await report.getAttribute('data-incident-id');
  await error.getByRole('button',{name:'Try again',exact:true}).click();
  await expect(page.locator('[data-testid="home-create-game"][data-action="create-game"]').first()).toBeEnabled();
  expect(creates).toBe(0);
  await expect(error).toHaveCount(0);
  await expect(page.locator(`.issue-diagnostic[data-incident-id="${incident}"]`)).toContainText('Resolved');
  expect(await page.evaluate(async () => (await (await fetch('/api/auth/session')).json()).contextId)).toBe(session);
  expect(registrations).toBe(1);
  await openRecoveredFriendChoice(page);
  await continueFriendIntroduction(page,{expectedRole:username});
  await expect(page.getByTestId('game-shell')).toBeVisible();
  expect(registrations).toBe(1);
});
async function makeAccountMove(page) {
  const action = await page.evaluate(async () => {
    const session = await (await fetch("/api/auth/session")).json();
    const gameId = decodeURIComponent(location.hash.match(/^#\/game\/([^?]+)/)[1]);
    const response = await fetch(`/api/shell/games/${encodeURIComponent(gameId)}`, {
      headers: { "X-Righelt-Auth-Version": "2", "X-Righelt-Session": session.contextId },
    });
    if (!response.ok) throw new Error(`Game read failed: ${response.status}`);
    const body = await response.json();
    return body.game.legalActions.find(item => item.from && item.to);
  });
  expect(action).toBeTruthy();
  await submitPlayableAction(page, action);
}
async function account(page) {
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "Account", exact: true })).toBeVisible();
}

test("registration can explicitly start an account Friend game and the same seat works in another browser", async ({ page, browser }) => {
  const username = uniqueName();
  await register(page, username, { gate: true });
  await expect(page.getByTestId("game-shell")).toBeVisible();
  await expect(page.getByTestId("game-role")).toContainText(username);
  const gameUrl = page.url();
  const cookies = await page.context().cookies();
  const cookie = cookies.find(item => item.name === "__Host-righelt_session");
  expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: "Lax", path: "/" });
  const second = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const other = await second.newPage();
    await other.goto(gameUrl);
    await expect(other.getByTestId("game-shell")).toBeVisible();
    await expect(other.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
    await signIn(other, username);
    await expect(other.getByTestId("game-role")).toContainText(username);
    expect(other.url()).toBe(gameUrl);
    const before = await getHistoryMoveCount(page);
    await makeAccountMove(other);
    await expect.poll(() => getHistoryMoveCount(page)).toBeGreaterThan(before);
  } finally { await second.close(); }
});

test("account forms support autofill, keyboard focus, narrow layouts and cancellation", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await openPlaySignIn(page);
  await expect(dialog(page).getByLabel("Username", { exact: true })).toHaveAttribute("autocomplete", "username");
  await expect(dialog(page).getByLabel("Password", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Create account", exact: true }).click();
  await expect(dialog(page).getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "new-password");
  const axe = await new AxeBuilder({ page }).include('[data-testid="account-dialog"]').analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("account-narrow.png") });
  await dialog(page).getByLabel("Password", { exact: true }).fill(password);
  await dialog(page).getByRole("button", { name: "Hide password", exact: true }).click();
  await expect(dialog(page).getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
  await dialog(page).getByRole("button", { name: "Close", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(dialog(page).getByLabel("Username", { exact: true })).toBeFocused();
  const box = await dialog(page).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(391);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).not.toBeVisible();
  // The narrow account entry lives in the navigation menu. Closing its dialog
  // returns focus to the stable menu toggle rather than a now-hidden menu item.
  await expect(page.getByRole("button", { name: "Open navigation menu", exact: true })).toBeFocused();
  expect(new URL(page.url()).hash).not.toContain("game/");
});

passwordSessionTest("password change revokes old sessions while retaining the current browser", async ({ page, passwordSessionResources }) => {
  const username = uniqueName();
  await register(page, username, { gate: true });
  const gameUrl = page.url();
  const sibling = await passwordSessionResources.newSiblingPage();
  await sibling.goto(gameUrl);
  const separate = await passwordSessionResources.newIndependentContext();
  const other = await separate.newPage();
  await other.goto(gameUrl);
  await signIn(other, username);
  await account(page);
  await dialog(page).getByRole("button", { name: "Change password", exact: true }).click();
  await expect(dialog(page).getByLabel("Current password", { exact: true })).toHaveCount(0);
  await expect(dialog(page).getByLabel("New password", { exact: true })).toHaveAttribute("type", "text");
  await expect(dialog(page).getByTestId("password-requirements")).toBeVisible();
  await dialog(page).getByLabel("New password", { exact: true }).fill(replacement);
  await expect(dialog(page).getByTestId("password-requirements").locator('[data-state="met"]')).toHaveCount(3);
  await dialog(page).getByRole("button", { name: "Change password", exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  await expect(other.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false", { timeout: 15000 });
  await expect(other.getByTestId("game-board")).toBeVisible();
  await other.reload();
  await expect(other.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
  await signIn(other, username, replacement);
  await expect(other.getByTestId("game-role")).toContainText(username);
  await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
  await expect(sibling.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
});

test("browser logout revokes shared tabs but retains an independent session", async ({ page, browser }) => {
  const username = uniqueName();
  await register(page, username, { gate: true });
  const gameUrl = page.url();
  const sibling = await page.context().newPage();
  const separate = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await sibling.goto(gameUrl);
    await expect(sibling.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
    const other = await separate.newPage();
    await other.goto(gameUrl);
    await signIn(other, username);
    await expect(other.getByTestId("game-role")).toContainText(username);
    await expect(other.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
    await account(page);
    await dialog(page).getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(sibling.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
    await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
    await expect(page.getByTestId("game-board")).toBeVisible();
    await expect(sibling.getByTestId("game-board")).toBeVisible();
    await other.reload();
    await expect(other.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
    await expect(other.getByTestId("game-role")).toContainText(username);
  } finally { await sibling.close(); await separate.close(); }
});

test("offline logout blocks local authority until server revocation finishes", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    window.__accountConnectivity = [];
    const record = data => window.__accountConnectivity.push({ ...data, time: performance.now(), online: navigator.onLine });
    for (const type of ["online", "offline"]) window.addEventListener(type, () => record({ type }));
    window.addEventListener("error", event => record({ type: "error", message: event.message }));
    window.addEventListener("unhandledrejection", event => record({ type: "unhandledrejection", message: String(event.reason) }));
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const path = new URL(typeof args[0] === "string" ? args[0] : args[0].url, location.href).pathname;
      if (!path.startsWith("/api/auth/")) return original(...args);
      record({ type: "request", path });
      try { const response = await original(...args); record({ type: "response", path, status: response.status }); return response; }
      catch (error) { record({ type: "failure", path, error: error.name }); throw error; }
    };
  });
  const username = uniqueName();
  await register(page, username, { gate: true });
  const before = await getHistoryMoveCount(page);
  await account(page);
  await page.context().setOffline(true);
  await dialog(page).getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByText("Sign-out pending", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
  await expect(page.getByTestId("game-board")).toBeVisible();
  await page.context().setOffline(false);
  try { await expect(page.getByText("Sign-out pending", { exact: true })).not.toBeVisible(); }
  finally {
    const events = await page.evaluate(() => window.__accountConnectivity);
    await testInfo.attach("account-connectivity", { body: JSON.stringify(events, null, 2), contentType: "application/json" });
    if (testInfo.status !== "passed") console.log("Account connectivity:", JSON.stringify(events));
  }
  await page.reload();
  await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
  await signIn(page, username);
  await expect(page.getByTestId("game-role")).toContainText(username);
  expect(await getHistoryMoveCount(page)).toBe(before);
});

test("expiry leaves the board visible and signing in restores the same seat", async ({ page }) => {
  const username = uniqueName();
  await register(page, username, { gate: true });
  const before = await getHistoryMoveCount(page);
  await control("expire-sessions");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByTestId("game-board")).toBeVisible();
  await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
  await signIn(page, username);
  await expect(page.getByTestId("game-role")).toContainText(username);
  expect(await getHistoryMoveCount(page)).toBe(before);
});

test("logout retries a stalled session read while keeping local play blocked", async ({ page }) => {
  await register(page, uniqueName(), { gate: true });
  await account(page);
  let reads = 0, release, started;
  const held = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  await page.route("**/api/auth/session", async route => {
    if (++reads === 1) {
      started();
      await held;
      await route.abort().catch(() => {});
    } else await route.continue();
  });
  try {
    await dialog(page).getByRole("button", { name: "Sign out", exact: true }).click();
    await entered;
    await expect(page.getByText("Sign-out pending", { exact: true })).toBeVisible();
    await expect(page.getByTestId("account-open")).toBeVisible();
    await expect(page.getByTestId("account-open")).toHaveAttribute("data-authenticated", "false");
    await expect(page.getByTestId("game-board")).toBeVisible();
    // This is the existing ten-second assertion budget, including the bounded
    // attempt and ordinary retry. A stalled read must not suppress recovery.
    await expect(page.getByText("Sign-out pending", { exact: true })).not.toBeVisible();
    expect(reads).toBeGreaterThanOrEqual(2);
    const session = await page.evaluate(async () => (await fetch("/api/auth/session")).json());
    expect(session.authenticated).toBe(false);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("a delayed renewal cookie cannot overwrite an account switch", async ({ page }) => {
  const first = uniqueName(), second = uniqueName();
  await register(page, first);
  await account(page);
  await dialog(page).getByRole("button", { name: "Sign out", exact: true }).click();
  await register(page, second);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let intercepted;
  const arrived = new Promise(resolve => { intercepted = resolve; });
  await page.route("**/api/auth/activity", async route => {
    const response = await route.fetch();
    intercepted();
    await held;
    await route.fulfill({ response });
  });
  // Logout retires the generation and aborts the old renewal. A new sign-in
  // may proceed after revocation even while the obsolete route remains held.
  try {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await arrived;
    await account(page);
    const aborted = page.waitForEvent("requestfailed", { predicate: request => new URL(request.url()).pathname === "/api/auth/activity" });
    await signOutAndOpenSignIn(page);
    await aborted;
    await enterUsername(page, first);
    await dialog(page).getByLabel("Password", { exact: true }).fill(password);
    await dialog(page).getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(dialog(page)).not.toBeVisible();
    await continueFriendIntroduction(page,{play:false});
    release();
    await page.unrouteAll({ behavior: "wait" });
    const state = await page.evaluate(async () => (await fetch("/api/auth/session", { cache: "no-store" })).json());
    expect(state.account.username).toBe(first);
    await account(page);
    await expect(dialog(page)).toContainText(`@${first}`);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("current public names follow the account across browsers through the minimal settings form", async ({ page, browser }) => {
  const username = uniqueName();
  await register(page, username, { gate: true });
  const gameUrl = page.url();
  const separate = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const other = await separate.newPage();
    await other.goto(gameUrl);
    await signIn(other, username);
    await account(other);
    await expect(dialog(other).getByLabel("View preference")).toHaveCount(0);
    await expect(dialog(other).getByRole("button", { name: "Replay tutorial" })).toHaveCount(0);
    await expect(dialog(other).getByRole("button", { name: "Switch account" })).toHaveCount(0);
    await dialog(other).getByRole("button", { name: "Close", exact: true }).click();
    await account(page);
    await dialog(page).getByLabel("Display name", { exact: true }).fill("Étoile 🌟");
    await expect(dialog(page).locator("[data-autosave-status]")).toHaveText("Saved");
    await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
    expect(page.url()).toBe(gameUrl);
    // The account dialog snapshots the session when it opens. Wait for the
    // foreground refresh body before opening it, especially on slower WebKit.
    const refreshed = other.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/auth/session" && response.status() === 200);
    await other.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const refreshedSession = await (await refreshed).json();
    expect(refreshedSession.account.displayName).toBe("Étoile 🌟");
    await account(other);
    await expect(dialog(other).getByLabel("Display name", { exact: true })).toHaveValue("Étoile 🌟");
    await dialog(other).getByRole("button", { name: "Close", exact: true }).click();
    await other.reload();
    await switchGamePanel(other,"players");
    const ownPlayer=other.getByTestId("participant-player-1").getByRole("button");
    await expect(ownPlayer).toContainText("You");
    await expect(ownPlayer).not.toContainText("Étoile 🌟");
    await expect(ownPlayer).toHaveAccessibleName("Étoile 🌟, you, Red, Connected");
    await expect(ownPlayer).toHaveAttribute("data-username",username);
    await expect(other.getByTestId("history-player-names")).toHaveCount(0);
    const spectator = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const guest = await spectator.newPage();
      await guest.goto(gameUrl);
      await switchGamePanel(guest,"players");
      const person = guest.getByTestId("participant-player-1").getByRole("button");
      await expect(person).toContainText("Étoile 🌟");
      await person.click();
      const profileDialog = guest.getByTestId("public-profile");
      await expect(profileDialog).toContainText("Joined");
      await expect(person).toHaveAttribute("aria-expanded","true");
      await expect(person).toHaveAttribute("data-username",username);
      // Safari pointer clicks need not focus buttons. Exercise keyboard
      // collapse explicitly to verify the focus-preservation contract.
      await person.focus();
      await person.press("Enter");
      await expect(profileDialog).toHaveCount(0);
      await expect(person).toBeFocused();
      const publicResponse = await spectator.request.get(new URL(`/api/profiles/${username.toLowerCase()}`, gameUrl).href);
      expect(publicResponse.headers()["cache-control"]).toBe("no-store");
      const profile = await publicResponse.json();
      expect(Object.keys(profile).sort()).toEqual(["displayName", "joinedMonth", "username"]);
      expect(profile).toMatchObject({ username, displayName: "Étoile 🌟", joinedMonth: expect.stringMatching(/^\d{4}-\d{2}$/) });
    } finally { await spectator.close(); }
  } finally { await separate.close(); }
});

const tutorialPreference = page => page.evaluate(async () => (await (await fetch("/api/auth/session")).json()).account.preferences.tutorial);

test("tutorial skipping and completion persist without manual replay resetting them", async ({ page, browser }) => {
  const username = uniqueName();
  await register(page, username);
  await page.goto("/#/tutorial");
  await page.getByRole("button", { name: "Skip tutorial", exact: true }).click();
  await expect(page).toHaveURL(/#\/(?:\?|$)/);
  await expect.poll(() => tutorialPreference(page)).toBe("skipped");
  await page.goto("/#/tutorial");
  await page.getByRole("button", { name: "Finish Tutorial", exact: true }).click();
  await expect(page).toHaveURL(/#\/(?:\?|$)/);
  const separate = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const other = await separate.newPage();
    await other.goto(page.url());
    await signIn(other, username);
    await expect.poll(() => tutorialPreference(other)).toBe("completed");
    await other.goto("/#/tutorial");
    await other.getByRole("button", { name: "Skip tutorial", exact: true }).click();
    await expect(other).toHaveURL(/#\/(?:\?|$)/);
    await expect.poll(() => tutorialPreference(other)).toBe("completed");
  } finally { await separate.close(); }
});

test("tutorial saving reports diagnostics, coalesces actions, and ignores a late response after leaving", async ({ page }) => {
  await register(page, uniqueName());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/tutorial");
  let attempts = 0, release, held;
  const waiting = new Promise(resolve => { held = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/api/account", async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: "temporarily_unavailable" }) });
    const response = await route.fetch();
    held();
    await gate;
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Finish Tutorial", exact: true }).click();
  const error = page.getByTestId("tutorial-saving-error");
  await expect(error).toContainText("We couldn’t save your lesson progress. Please try again.");
  const caret = error.getByRole("button", { name: "Show diagnostic details", exact: true });
  const hitTarget = await caret.boundingBox();
  expect(hitTarget.width).toBeGreaterThanOrEqual(44);
  expect(hitTarget.height).toBeGreaterThanOrEqual(44);
  await caret.click();
  await expect(error.locator("pre")).toContainText("lesson_progress");
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("Denied"); } } }); });
  await error.getByRole("button", { name: "Copy full details", exact: true }).click();
  await expect(error).toContainText("Copy the full details below");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("lesson-saving-diagnostics-phone.png") });
  await page.getByRole("button", { name: "Finish Tutorial", exact: true }).click();
  await waiting;
  await expect(page.getByRole("button", { name: "Finish Tutorial", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Skip tutorial", exact: true })).toBeDisabled();
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.getByTestId("tutorial-saving-error")).toHaveCount(0);
  const completed = page.waitForResponse(response => response.url().endsWith("/api/account") && response.request().method() === "PATCH");
  release();
  await completed;
  await expect(page).toHaveURL(/#\/(?:\?|$)/);
  expect(attempts).toBe(2);
  await page.evaluate(() => { location.hash = "#/tutorial"; });
  await expect(page.getByTestId("tutorial-saving-error")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Finish Tutorial", exact: true })).toBeEnabled();
});

for (const gesture of ["pointer", "keyboard"]) test(`finishing the home load during a ${gesture} gesture does not swallow the guest play click`, async ({ page }) => {
  // Hold application time only while preparing the deliberately parked reads.
  // Real input actionability can take longer than the normal read deadline.
  const frozenAt = Date.now();
  await page.clock.install({ time: frozenAt - 60_000 });
  await page.clock.pauseAt(frozenAt);
  let release;
  const released = new Promise(resolve => { release = resolve; });
  const heldSections = new Set();
  const creates = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/shell/games") creates.push(request);
  });
  await page.route(/\/api\/shell\/games(?:\?|$)/, async route => {
    const request = route.request();
    const section = new URL(request.url()).searchParams.get("section");
    if (request.method() !== "GET" || !["completed", "my", "other"].includes(section)) return route.continue();
    heldSections.add(section);
    await released;
    // Release the browser's real request without a second Node/TLS fetch.
    await route.continue();
  });
  try {
    await page.goto("/");
    const trigger = page.getByTestId("home-create-game");
    await expect(trigger).toBeVisible();
    await expect.poll(() => [...heldSections].sort()).toEqual(["completed", "my", "other"]);
    await expect(page.getByTestId("home-section-skeleton")).toHaveCount(3);
    const originalTrigger = await trigger.elementHandle();
    expect(originalTrigger).not.toBeNull();
    if (gesture === "pointer") { await trigger.hover(); await page.mouse.down(); }
    else { await trigger.focus(); await page.keyboard.down("Space"); }
    // Home loading awaits all three sections. Finish all three while activation is held.
    // The unchanged application deadline applies once real reads can proceed.
    await page.clock.resume();
    const refreshed = Promise.all(["completed", "my", "other"].map(async section => {
      const response = await page.waitForResponse(response => {
        const url = new URL(response.url());
        return response.request().method() === "GET" && url.pathname === "/api/shell/games" && url.searchParams.get("section") === section;
      });
      expect(response.ok()).toBe(true);
      expect(await response.finished()).toBeNull();
    }));
    release();
    await refreshed;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await originalTrigger.evaluate(element => element.isConnected), "Home loading must preserve the pressed control").toBe(true);
    if (gesture === "keyboard") expect(await originalTrigger.evaluate(element => document.activeElement === element)).toBe(true);
    expect(creates).toHaveLength(0);
    await expect(dialog(page)).not.toBeVisible();
    if (gesture === "pointer") await page.mouse.up();
    else await page.keyboard.up("Space");
    await expect(page.getByRole('dialog',{name:'Friend',exact:true})).toBeVisible();
    // Rendering is deferred while activation is held. Check its success after
    // release, so an error path cannot masquerade as a finished home load.
    await expect(page.getByTestId("home-section-skeleton")).toHaveCount(0);
    expect(await page.evaluate(() => window.__righeltLastError)).toBeFalsy();
    expect(creates).toHaveLength(0);
    await expect(page).not.toHaveURL(/#\/game\//);
  } finally {
    release();
    if (!page.isClosed()) {
      await page.clock.resume();
      if (gesture === "pointer") await page.mouse.up();
      else await page.keyboard.up("Space");
      await page.unrouteAll({ behavior: "wait" });
    }
  }
});

test("a stalled startup read recovers before granting guest play", async ({ page }) => {
  let requests = 0, release, resumed;
  const held = new Promise(resolve => { release = resolve; });
  const recoveryStarted = new Promise(resolve => { resumed = resolve; });
  await page.route("**/api/shell/bootstrap", async route => {
    if (++requests === 1) {
      await held;
      await route.abort().catch(() => {});
    } else { resumed(); await route.continue(); }
  });
  try {
    await page.goto("/");
    // The deliberate initial stall consumes the production bootstrap deadline.
    // Start the unchanged UI-ready assertion once automatic recovery begins.
    await recoveryStarted;
    await waitForAccountStartup(page);
    expect(requests).toBeGreaterThanOrEqual(2);
    await page.getByTestId("home-create-game").click();
    await expect(page.getByRole('dialog',{name:'Friend',exact:true})).toBeVisible();
    await expect(dialog(page)).not.toBeVisible();
    await expect(page).not.toHaveURL(/#\/game\//);
  } finally { release(); }
});

test("switching accounts in another tab retires the old settings form", async ({ page, request, baseURL }) => {
  const first = uniqueName(), second = uniqueName();
  // The spare account is a prerequisite. Keep its setup outside the browser
  // cookie jar so this case spends its budget on the actual cross-tab switch.
  const headers = {
    Origin: new URL(baseURL).origin,
    [AUTH_REQUEST_HEADER]: "1",
    [AUTH_PROTOCOL_HEADER]: String(AUTH_PROTOCOL_VERSION),
  };
  const registered = await request.post("/api/auth/register", { headers, data: { username: second, password } });
  expect(registered.status()).toBe(200);
  const session = await registered.json();
  expect(session.account.username).toBe(second);
  expect(session.contextId).toBeTruthy();
  const loggedOut = await request.post("/api/auth/logout", {
    headers: { ...headers, [SESSION_CONTEXT_HEADER]: session.contextId }, data: {},
  });
  expect(loggedOut.status()).toBe(200);
  await register(page, first);
  const sibling = await page.context().newPage();
  try {
    await sibling.goto("/");
    await expect(sibling.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
    await account(page);
    await dialog(page).getByLabel("Display name", { exact: true }).fill("Unsaved first account name");
    await account(sibling);
    await signOutAndOpenSignIn(sibling);
    await enterUsername(sibling, second);
    await dialog(sibling).getByLabel("Password", { exact: true }).fill(password);
    await dialog(sibling).getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(dialog(sibling)).not.toBeVisible();
    await expect(dialog(page)).not.toBeVisible();
    // The old form closes on logout, before this tab has adopted the new session.
    await expect(page.getByTestId("account-open")).toHaveAttribute("data-authenticated", "true");
    await account(page);
    await expect(dialog(page)).toContainText(`@${second}`);
    await expect(dialog(page).getByLabel("Display name", { exact: true })).toHaveValue(second);
  } finally { await sibling.close(); }
});

test("keyboard board activation stays view-only until explicit sign in without losing the board", async ({ page, browser }) => {
  const username = uniqueName();
  await register(page, username, { gate: true });
  const gameUrl = page.url();
  const otherContext = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const owner = await otherContext.newPage();
    await owner.goto(gameUrl);
    await signIn(owner, username);
    await expect(owner.getByTestId("game-role")).toContainText(username);
    await account(page);
    await dialog(page).getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(dialog(page)).not.toBeVisible();
    await expect(page.getByText("Sign-out pending", { exact: true })).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "false");
    const before = await getHistoryMoveCount(page);
    const cell = page.locator("#shell-board button").first();
    await expect(cell).toBeVisible();
    await cell.focus();
    // A real remote move replaces the board while the spectator is using its
    // keyboard. Keep focus on the same coordinate before physical Enter.
    await makeAccountMove(owner);
    await expect.poll(() => getHistoryMoveCount(page)).toBeGreaterThan(before);
    await expect(cell).toBeFocused();
    await expect(page.getByText("Sign in to play this account game.", { exact: false })).toBeVisible();
    await page.keyboard.press("Enter");
    // Wrong-mode direct links remain inspectable and never turn a board gesture
    // into implicit account authority. Authentication is a separate action.
    await expect(dialog(page)).not.toBeVisible();
    expect(page.url()).toBe(gameUrl);
    await expect(page.getByTestId("game-board")).toBeVisible();
    await openPlaySignIn(page);
    await expect(dialog(page).getByRole("heading", { name: "Log in to start playing", exact: true })).toBeVisible();
    await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
    expect(page.url()).toBe(gameUrl);
    await expect(page.getByTestId("game-board")).toBeVisible();
  } finally { await otherContext.close(); }
});

test("a delayed play continuation is discarded after a cross-tab account switch", async ({ page, request, baseURL }) => {
  const foreground=async tab=>{
    await tab.bringToFront();
    await expect.poll(()=>tab.evaluate(()=>!document.hidden&&document.hasFocus())).toBe(true);
  };
  await page.context().addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__heldAccountLists = [];
    window.__heldLogoutBodies = [];
    window.__holdLogoutBodies = true;
    window.__accountSessionReads = { pending: 0, username: null };
    window.fetch = async (...args) => {
      const sessionRead = new URL(args[0], location.href).pathname === "/api/auth/session";
      if (sessionRead) window.__accountSessionReads.pending++;
      let response;
      try {
        response = await original(...args);
        if (sessionRead) {
          const session = await response.clone().json();
          window.__accountSessionReads.username = session.authenticated ? session.account.username : null;
        }
      } finally { if (sessionRead) window.__accountSessionReads.pending--; }
      if (window.__holdAccountLists && new URL(args[0], location.href).pathname === "/api/shell/games" && (!args[1]?.method || args[1].method === "GET")) {
        const json = response.json.bind(response);
        response.json = async () => {
          const body = await json();
          await new Promise(resolve => window.__heldAccountLists.push(resolve));
          return body;
        };
      }
      // Controllers capture fetch during bootstrap. Install this response-body
      // hold before either tab starts, including the peer that may win the lock.
      if (new URL(args[0], location.href).pathname === "/api/auth/logout") {
        const json = response.json.bind(response);
        response.json = async () => {
          const body = await json();
          if (window.__holdLogoutBodies) await new Promise(resolve => window.__heldLogoutBodies.push(resolve));
          return body;
        };
      }
      return response;
    };
  });
  const first = uniqueName(), second = uniqueName();
  // This case covers continuation retirement, not registration form mechanics.
  // Create real accounts in the isolated API fixture cookie jar;
  // the browser remains anonymous and still performs both actual UI logins.
  for (const username of [second, first]) {
    const headers = {
      Origin: new URL(baseURL).origin,
      [AUTH_REQUEST_HEADER]: "1",
      [AUTH_PROTOCOL_HEADER]: String(AUTH_PROTOCOL_VERSION),
    };
    const registered = await request.post("/api/auth/register", {
      headers, data: { username, password },
    });
    expect(registered.status()).toBe(200);
    const session = await registered.json();
    expect(session.account.username).toBe(username);
    const sessionHeaders = { ...headers, [SESSION_CONTEXT_HEADER]: session.contextId };
    const loggedOut = await request.post("/api/auth/logout", { headers: sessionHeaders, data: {} });
    expect(loggedOut.status()).toBe(200);
  }
  await page.goto("/");
  const sibling = await page.context().newPage();
  const logoutRequests = [], failedLogouts = [];
  const observeLogout = request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/auth/logout") logoutRequests.push(request);
  };
  const observeFailedLogout = request => { if (logoutRequests.includes(request)) failedLogouts.push(request); };
  page.context().on("request", observeLogout);
  page.context().on("requestfailed", observeFailedLogout);
  let creates = 0, signingOut;
  page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/shell/games") creates++; });
  try {
    await sibling.goto("/");
    await foreground(page);
    await openPlaySignIn(page);
    await enterUsername(page, first);
    await dialog(page).getByLabel("Password", { exact: true }).fill(password);
    await page.evaluate(() => { window.__holdAccountLists = true; });
    await dialog(page).getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(dialog(page)).not.toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__heldAccountLists.length)).toBeGreaterThan(0);
    await expect(sibling.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("data-authenticated", "true");
    await foreground(sibling);
    await account(sibling);
    // Keep the normal confirmation budget after this fixture releases its
    // intentional response-body hold, rather than spending it inside the hold.
    signingOut = sibling.getByTestId("account-dialog").getByRole("button", {name:"Sign out",exact:true}).click();
    signingOut.catch(() => {}); // Cleanup below also drains this owned native click on assertion failure.
    await expect.poll(async () => (await Promise.all([page, sibling].map(tab =>
      tab.evaluate(() => window.__heldLogoutBodies.length),
    ))).reduce((total, count) => total + count, 0)).toBe(1);
    await expect(page.getByTestId("account-open")).toHaveAttribute("data-authenticated", "false");
    await expect.poll(() => page.evaluate(async () =>
      (await navigator.locks.query()).pending.filter(lock => lock.name === "righelt.session-cookie.v1").length,
    )).toBeGreaterThan(0);
    expect(logoutRequests).toHaveLength(1);
    await Promise.all([page, sibling].map(tab => tab.evaluate(() => {
      window.__holdLogoutBodies = false;
      window.__heldLogoutBodies.splice(0).forEach(resolve => resolve());
    })));
    await signingOut;
    await expect.poll(() => sibling.evaluate(() => localStorage.getItem("righelt.account.logout-pending.v1"))).toBeNull();
    await openPlaySignIn(sibling);
    await enterUsername(sibling, second);
    await dialog(sibling).getByLabel("Password", { exact: true }).fill(password);
    await dialog(sibling).getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(dialog(sibling)).not.toBeVisible();
    // The sibling closing its form does not mean this tab has consumed both
    // storage/channel invalidations. Wait for its own settled second session.
    await expect.poll(() => page.evaluate(() => ({
      ...window.__accountSessionReads,
      authenticated: document.querySelector('[data-testid="account-open"]')?.dataset.authenticated,
    }))).toEqual({ pending: 0, username: second, authenticated: "true" });
    await foreground(page);
    await account(page);
    await expect(dialog(page)).toContainText(`@${second}`);
    await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
    await page.evaluate(async () => {
      window.__holdAccountLists = false;
      window.__heldAccountLists.splice(0).forEach(resolve => resolve());
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(creates).toBe(0);
    expect(logoutRequests).toHaveLength(1);
    expect(failedLogouts).toHaveLength(0);
    expect(new URL(page.url()).hash).not.toContain("game/");
  } finally {
    if (!page.isClosed()) await page.evaluate(() => window.__heldAccountLists.splice(0).forEach(resolve => resolve()));
    await Promise.all([page, sibling].filter(tab => !tab.isClosed()).map(tab => tab.evaluate(() => {
      window.__holdLogoutBodies = false;
      window.__heldLogoutBodies?.splice(0).forEach(resolve => resolve());
    })));
    await signingOut?.catch(() => {});
    page.context().off("request", observeLogout);
    page.context().off("requestfailed", observeFailedLogout);
    await sibling.close();
  }
});

test('a failed continuation read preserves the play choice for explicit retry', async ({ page }) => {
  await page.goto('/');
  await openPlaySignIn(page);
  await dialog(page).getByRole('button', { name: 'Create account', exact: true }).click();
  const username=uniqueName();
  await enterUsername(page, username);
  await dialog(page).getByLabel('Password', { exact: true }).fill(password);
  let denyReads = true;
  let creates = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/shell/games') creates++; });
  await page.route('**/api/shell/games?**', async route => {
    if (denyReads) await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporarily_unavailable' }) });
    else await route.continue();
  });
  await dialog(page).getByRole('button', { name: 'Create account & continue', exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  await expect(page.getByTestId('account-continuation-error').getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  expect(creates).toBe(0);
  denyReads = false;
  await page.getByTestId('account-continuation-error').getByRole('button', { name: 'Try again', exact: true }).click();
  await openRecoveredFriendChoice(page);
  expect(creates).toBe(0);
  await page.getByRole('button',{name:'Start a friend game',exact:true}).click();
  await expect(page).toHaveURL(/#\/game\//);
  await expect(page.getByTestId('game-role')).toContainText(username);
  expect(creates).toBe(1);
});

test("long profile names remain accessible to observers without covering the board", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await register(page, uniqueName(), { gate: true });
  const gameId = decodeURIComponent(new URL(page.url()).hash.match(/^#\/game\/([^?]+)/)[1]);
  await account(page);
  const displayName = profileLayoutDisplayName;
  await dialog(page).getByLabel("Display name", { exact: true }).fill(displayName);
  await expect(dialog(page).locator("[data-autosave-status]")).toHaveText("Saved");
  await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
  const owner = page.getByTestId("participant-player-1").getByRole("button");
  await expect(owner).toHaveText('You');
  await expect(owner).toHaveAccessibleName(`${displayName}, you, Red, Connected`);
  const username=await owner.getAttribute('data-username');expect(username).toBeTruthy();
  await owner.focus();await owner.press('Enter');await expect(page.getByTestId('public-profile')).toContainText('Joined');await expect(page.getByTestId('public-profile').locator('bdi')).toHaveText(displayName);
  await expect(owner).toHaveAttribute('aria-expanded','true');await expect(owner).toBeFocused();await expect(owner).toHaveText('You');
  // The owner and a separate public observer receive the full
  // saved name, accessible identity and real profile control at the same width.
  const observerContext=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1366,height:900}});
  try{
    const observer=await observerContext.newPage();await observer.goto(page.url());
    await expect(observer.getByTestId('game-board')).toBeVisible();await switchGamePanel(observer,'players');
    const profile=observer.getByTestId('participant-player-1').getByRole('button');
    await expect(profile).toHaveText(displayName);await expect(profile).toHaveAttribute('data-username',username);
    await expect(profile).toHaveAccessibleName(`${displayName}, Red, Connected`);
    let geometry;
    await expect.poll(async()=>{geometry=await observer.evaluate(sampleParticipantGeometry);return geometry!==null;}).toBe(true);
    expect(geometry.x).toBeGreaterThanOrEqual(geometry.panelX);
    expect(geometry.x+geometry.width).toBeLessThanOrEqual(geometry.panelX+geometry.panelWidth);
    expect(geometry.scrollWidth<=geometry.clientWidth+1).toBe(true);
    await profile.focus();await profile.press('Enter');await expect(observer.getByTestId('public-profile')).toContainText('Joined');
    await expect(profile).toHaveAttribute('aria-expanded','true');await expect(profile).toBeFocused();
    await expect(profile).toHaveText(displayName);await expect(profile).toHaveAttribute('data-username',username);
  }finally{await observerContext.close();}
  await page.getByRole('link',{name:'Righelt',exact:true}).click();
  const card=page.locator(`a.mini-board-card-link-surface[data-game-id="${gameId}"]`);
  await expect(card).toBeVisible();
  await expect(card.locator('.game-title-matchup bdi').first()).toHaveText('You');
  await expect(card.locator('.mini-board-preview-status')).toHaveText('Your turn to play');
  await page.screenshot({path:test.info().outputPath('canonical-home-name-desktop.png')});
  await page.setViewportSize({width:390,height:900});
  await expect.poll(()=>card.locator('.mini-board-preview-status').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath('canonical-home-name-mobile.png')});
  await page.setViewportSize({width:1440,height:1000});await card.click();
  await expect(page.getByRole('button',{name:'Debug',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Debug',exact:true}).click();
  const analysis=page.locator('[data-debug-section="analysis"]');await analysis.locator('summary').click();
  await expect(analysis.locator('.debug-section-body > p').first().locator('bdi')).toHaveText('your perspective');
  await expect(analysis.locator('.debug-section-body > p').first().locator('.sr-only')).toHaveText('Red: ');
  await page.getByRole('button',{name:'Close Debug mode',exact:true}).click();
  const scenarioId=await page.evaluate(async()=>{const response=await fetch('/scenarios/catalog.json');if(!response.ok)throw Error('Catalog unavailable');const catalog=await response.json();return catalog.scenarios.find(item=>(item.resultingState??item.initialState)?.sideToMove==='P1'&&!item.savedSelection?.target)?.id;});
  expect(scenarioId).toBeTruthy();
  await page.getByRole('button',{name:'Scenarios',exact:true}).click();
  await page.locator('#scenario-select').selectOption(scenarioId);
  const preview=page.locator('.mini-board-card-scenario .mini-board-preview-status');
  await expect(preview.locator('bdi')).toHaveText(displayName);await expect(preview.locator('.sr-only')).toHaveText('Red: ');
  const curated=await page.evaluate(async()=>{const catalog=await(await fetch('/scenarios/catalog.json')).json();return catalog.scenarios.find(item=>item.id==='5bbc0ebf-ed20-4e12-8143-67eaa5cc8676');});
  expect(curated).toBeTruthy();await page.locator('#scenario-select').selectOption(curated.id);
  const description=page.locator('[data-scenario-editable="description"]');
  await expect(description.locator('bdi')).toHaveText([displayName,'Open seat']);
  await page.getByRole('button',{name:'Edit details',exact:true}).click();
  await expect(description).toHaveAttribute('contenteditable','plaintext-only');
  await expect(description).toHaveText(curated.description);await expect(description.locator('bdi')).toHaveCount(0);
  await page.locator('#scenario-select').selectOption(scenarioId);
  await page.getByRole('link',{name:'Righelt',exact:true}).click();
  await expect(preview).toHaveText('Preview: Red to play');await expect(preview.locator('bdi')).toHaveCount(0);
  await page.locator('#scenario-select').selectOption(curated.id);
  await expect(description).toHaveText(curated.description);await expect(description.locator('bdi')).toHaveCount(0);
});

 test("username lookup diagnostics redact entries and dismiss resolved details with stable focus", async ({ page }) => {
  let available = false;
  await page.route("**/api/auth/username*", async route => {
    if (available) await route.continue();
    else await route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({ok:false,error:"temporarily_unavailable"})});
  });
  await page.goto("/"); await waitForAccountStartup(page); await openPlaySignIn(page);
  await dialog(page).getByRole("button",{name:"Create account",exact:true}).click();
  const name = uniqueName(); await enterUsername(page,name);
  const status = dialog(page).locator("[data-username-status]");
  await expect(status).toContainText("We couldn’t check that username");
  await status.getByRole("button",{name:"Show diagnostic details",exact:true}).click();
  await expect(status.locator("pre")).toContainText("username_lookup");
  await expect(status.locator("pre")).not.toContainText(name);
  available = true; await enterUsername(page,uniqueName());
  await expect(status).toContainText("Resolved");
  await status.getByRole("button",{name:"Dismiss",exact:true}).click();
  await expect(status.getByRole("button",{name:"Show diagnostic details",exact:true})).toHaveCount(0);
  await expect(dialog(page).getByLabel("Username",{exact:true})).toBeFocused();
});
