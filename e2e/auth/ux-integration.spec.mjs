import {AUTH_CONTROL_ORIGIN} from "./fixture.mjs";
import {test,expect} from '@playwright/test';
import {openPlaySignIn,waitForAccountStartup} from './helpers.mjs';

async function createSelfPlayAccount(page) {
 await page.setViewportSize({width:1920,height:1100});
 expect((await fetch(`${AUTH_CONTROL_ORIGIN}/reset-limits`,{method:'POST'})).status).toBe(200);
 await page.goto('/');await waitForAccountStartup(page);
 await openPlaySignIn(page);
 const dialog=page.getByTestId('account-dialog');await expect(dialog).toBeVisible();
 await dialog.getByRole('button',{name:'Create account',exact:true}).click();
 await dialog.getByLabel('Username',{exact:true}).fill(`Ux_${Date.now().toString(36)}`);
 await dialog.getByLabel('Password',{exact:true}).fill('A tactile account password 482');
 await dialog.getByRole('button',{name:'Create account & continue',exact:true}).click();
 await page.getByRole('button',{name:'Play both sides',exact:true}).click();
 await expect(dialog).not.toBeVisible();await expect(page).toHaveURL(/#\/game\//);
 await expect(page.getByRole('button',{name:'Close invite',exact:true})).toHaveCount(0);
 return dialog;
}

test('self-play resumes after account creation and uses responsive account controls',async({page},info)=>{
 const dialog=await createSelfPlayAccount(page);
 const account=page.getByTestId('account-open');await expect(account.locator('svg')).toBeVisible();
 await account.focus();await account.click();await expect(dialog.getByLabel('Display name',{exact:true})).toBeVisible();await expect(dialog).toHaveAttribute('data-presentation','flyout');expect(await dialog.evaluate(el=>el.matches(':modal'))).toBe(false);await expect(dialog.getByRole('button',{name:'Retry',exact:true})).not.toBeVisible();
 await page.evaluate(async()=>{await Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));});
 expect(await page.evaluate(()=>{const rail=document.querySelector('[data-testid="account-dialog"]').getBoundingClientRect();const main=document.querySelector('.shell-main-content').getBoundingClientRect();return main.right<=rail.left && document.documentElement.scrollWidth<=innerWidth+1;})).toBe(true);
 await page.screenshot({path:info.outputPath('account-wide.png')});
 await page.setViewportSize({width:375,height:812});
 await expect.poll(()=>dialog.evaluate(el=>el.matches(':modal'))).toBe(true);
 await expect.poll(()=>dialog.evaluate(el=>Math.round(el.getBoundingClientRect().width))).toBe(375);
 await expect.poll(()=>dialog.evaluate(el=>Math.round(el.getBoundingClientRect().height))).toBe(812);
 await page.screenshot({path:info.outputPath('account-phone.png')});
 await page.setViewportSize({width:1440,height:1000});
 await expect.poll(()=>dialog.evaluate(el=>el.matches(':modal'))).toBe(false);
 await dialog.getByRole('button',{name:'Change password',exact:true}).click();await expect(dialog.getByLabel('New password',{exact:true})).toHaveAttribute('type','text');
 await dialog.getByRole('button',{name:'Back',exact:true}).click();await dialog.getByRole('button',{name:'Close',exact:true}).click();
});

test('self-play profile controls preserve focus and expansion across viewer presence',async({page,browser},info)=>{
 const registered=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/register'&&response.request().method()==='POST');
 registered.catch(()=>{});
 await createSelfPlayAccount(page);const account=(await(await registered).json()).account;const expectedName=account.displayName||account.username;
 await page.setViewportSize({width:1440,height:1000});
 const red=page.getByTestId('participant-player-1').getByRole('button');
 await expect(red).toHaveText('You · Red');await expect(red).toHaveAccessibleName(`${expectedName}, you, Red, Connected`);const username=await red.getAttribute('data-username');expect(username).toBeTruthy();
 await red.click();
 const profile=page.getByTestId('public-profile');await expect(profile).toContainText('Joined');
 await expect(page.getByTestId('participant-player-1').getByRole('button')).toHaveAttribute('aria-expanded','true');
 // Presence updates may replace profile nodes between locator resolution and
 // evaluation. Inspect the current mounted geometry and motion atomically.
 await expect.poll(()=>page.evaluate(expectedName=>{
  const row=document.querySelector('[data-testid="participant-player-1"]');
  const name=row?.querySelector('.player-name'),button=row?.querySelector('[data-profile-key]');
  const profile=row?.querySelector('[data-testid="public-profile"]');
  if(!name?.isConnected||!button?.isConnected||!profile?.parentElement)return false;
  if(profile.parentElement.getAnimations().some(a=>(a.playState==='running'||a.pending)&&Number.isFinite(a.effect?.getComputedTiming().endTime)))return false;
  const nameRect=name.getBoundingClientRect(),buttonRect=button.getBoundingClientRect(),profileRect=profile.getBoundingClientRect();
  return name.textContent==='You · Red'&&button.dataset.profileName===expectedName&&nameRect.height>0&&profileRect.height>0&&profileRect.top>=buttonRect.bottom-1;
 },expectedName)).toBe(true);
 await page.screenshot({path:info.outputPath('profile-wide.png')});
 const blue=page.getByTestId('participant-player-2').getByRole('button');await expect(blue).toHaveText('You · Blue');await expect(blue).toHaveAccessibleName(`${expectedName}, you, Blue, Connected`);await expect(blue).toHaveAttribute('data-username',username);await blue.click();
 await expect(page.getByTestId('participant-player-1').getByRole('button')).toHaveAttribute('aria-expanded','false');
 await expect(blue).toHaveAttribute('aria-expanded','true');await blue.focus();
 const watcher=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}});
 try {
 const guest=await watcher.newPage();await guest.goto(new URL('/',page.url()).href);
 await openPlaySignIn(guest);
 const entry=guest.getByTestId('account-dialog');await entry.getByRole('button',{name:'Create account',exact:true}).click();
 const viewerName=`Viewer_${Date.now().toString(36)}`;await entry.getByLabel('Username',{exact:true}).fill(viewerName);await entry.getByLabel('Password',{exact:true}).fill('Another account password 482');
 await entry.getByRole('button',{name:'Create account & continue',exact:true}).click();await expect(entry).not.toBeVisible();
 await guest.goto(page.url());await guest.getByTestId('join-viewer').click();
 const viewers=page.getByTestId('viewers-section');await expect(viewers.getByRole('heading',{name:'Viewers',exact:true})).toBeVisible();
 await expect(viewers.locator('summary')).toHaveCount(0);await expect(viewers.getByTestId('participant-viewer')).toHaveCount(1);
 await expect(blue).toBeFocused();await expect(blue).toHaveAttribute('aria-expanded','true');await expect(blue).toHaveText('You · Blue');await expect(blue).toHaveAttribute('data-username',username);
 const viewerRow=page.getByTestId('participant-viewer');await expect(viewerRow).toBeVisible();await expect(viewerRow.getByRole('button')).toHaveAttribute('data-username',viewerName);await expect(viewerRow).toHaveText(viewerName);
 await expect(blue).toHaveAttribute('aria-expanded','true');await blue.focus();}finally{await watcher.close();}
 await blue.click();await expect(profile).toHaveCount(0);
});

test('a held account game creation shows its captured owner profile before any authoritative game response',async({page},info)=>{
 let release,requests=0;const held=new Promise(resolve=>release=resolve);
 await page.route('**/api/shell/games',async route=>{
  if(route.request().method()!=='POST'){await route.continue();return;}
  requests++;await held;await route.continue();
 });
 await page.addInitScript(()=>{
  window.__guestSeatFlashes=[];
  new MutationObserver(()=>{for(const row of document.querySelectorAll('[data-testid="participant-player-1"],[data-testid="participant-player-2"]'))if(/Guest player|Playing as a guest/.test(row.textContent))window.__guestSeatFlashes.push(row.dataset.testid);}).observe(document,{subtree:true,childList:true,characterData:true});
 });
 const registered=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/register'&&response.request().method()==='POST');
 try{
  await createSelfPlayAccount(page);const account=(await(await registered).json()).account;
  await expect.poll(()=>requests).toBe(1);
  const owner=page.getByTestId('participant-player-1').getByRole('button'),other=page.getByTestId('participant-player-2').getByRole('button');
  for(const button of [owner,other]){await expect(button).toHaveAttribute('data-action','public-profile');await expect(button).toHaveAttribute('data-username',account.username);}
  expect(await page.evaluate(()=>window.__guestSeatFlashes)).toEqual([]);
  await expect(page.locator('[data-shell-transition-phase]')).toHaveAttribute('data-shell-transition-phase','idle');
  await owner.focus();await owner.press('Enter');await expect(page.getByTestId('public-profile')).toContainText('Joined');await expect(owner).toHaveAttribute('aria-expanded','true');await expect(owner).toBeFocused();
  await page.screenshot({path:info.outputPath('held-account-profile.png')});
  const committed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/shell/games'&&response.request().method()==='POST');release();
  expect((await committed).status()).toBe(200);await expect(owner).toHaveAttribute('data-username',account.username);await expect(owner).toHaveAttribute('aria-expanded','true');await expect(owner).toBeFocused();await expect(page.getByTestId('public-profile')).toContainText('Joined');expect(requests).toBe(1);expect(await page.evaluate(()=>window.__guestSeatFlashes)).toEqual([]);
 }finally{release();await page.unrouteAll({behavior:'wait'});}
});
