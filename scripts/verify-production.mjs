import { chromium } from '@playwright/test';
import fs from 'node:fs/promises';
const browser=await chromium.launch({headless:true});
const context=await browser.newContext();
const page=await context.newPage();
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
await page.goto('https://finanx.pedrojgomezperez.workers.dev');
await page.getByRole('heading',{name:'Tu dinero, con perspectiva.'}).waitFor();
const failures=[];
for(const width of [360,390,768,1280,1440]){
 await page.setViewportSize({width,height:1000});
 for(const route of ['overview','transactions','accounts','investments','budgets','recurring','analysis','import','settings']){
  await page.goto('https://finanx.pedrojgomezperez.workers.dev/#'+route);
  await page.locator('main h1').waitFor();
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
  if(overflow)failures.push({width,route});
 }
}
await page.setViewportSize({width:1440,height:1080});await page.goto('https://finanx.pedrojgomezperez.workers.dev/');await page.locator('.main-chart svg').first().waitFor();await page.screenshot({path:'test-results/production-desktop.png',fullPage:true,animations:'disabled'});
await page.setViewportSize({width:390,height:844});await page.screenshot({path:'test-results/production-mobile.png',fullPage:true,animations:'disabled'});
const session=await page.evaluate(()=>fetch('/api/session').then(r=>r.json()));
const privateStatus=await page.evaluate(()=>fetch('/api/state').then(r=>r.status));
const svg=await fs.readFile('public/icon.svg','utf8');
for(const size of [192,512]){await page.setViewportSize({width:size,height:size});await page.setContent('<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>'+svg);await page.screenshot({path:`public/icon-${size}.png`});}
console.log(JSON.stringify({errors,overflow:failures,session,privateStatus},null,2));await browser.close();
if(errors.length||failures.length||privateStatus!==401)process.exitCode=1;
