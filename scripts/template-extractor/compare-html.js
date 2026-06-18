const puppeteer = require('puppeteer');

(async () => {
  const browser = await puppeteer.launch({ headless: true });

  // Get the exact HTML of the active slide from both
  const p1 = await browser.newPage();
  await p1.setViewport({ width: 1400, height: 900 });
  await p1.goto('http://localhost:3101/products/siux-black-carbon-revolution-3k', { waitUntil: 'networkidle0' });
  await new Promise(r => setTimeout(r, 3000));

  const t1 = await p1.evaluate(() => {
    const slide = document.querySelector('.product-media-item.active');
    return slide ? slide.outerHTML : 'NOT FOUND';
  });

  const p2 = await browser.newPage();
  await p2.setViewport({ width: 1400, height: 900 });
  await p2.goto('https://livepadel.ai/products/siux-black-carbon-revolution-3k', { waitUntil: 'networkidle0' });
  await new Promise(r => setTimeout(r, 3000));

  const t2 = await p2.evaluate(() => {
    const slide = document.querySelector('.product-media-item.active');
    return slide ? slide.outerHTML : 'NOT FOUND';
  });

  require('fs').writeFileSync('/tmp/template-slide.html', t1);
  require('fs').writeFileSync('/tmp/live-slide.html', t2);

  console.log('Saved to /tmp/template-slide.html and /tmp/live-slide.html');
  console.log('Template length:', t1.length);
  console.log('Live length:', t2.length);

  await browser.close();
})();
