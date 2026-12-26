import { chromium } from 'playwright';
const b = await chromium.connectOverCDP('http://127.0.0.1:9382');
for (const ctx of b.contexts()) for (const p of ctx.pages()) console.log('PAGE', p.url());
await b.close();
