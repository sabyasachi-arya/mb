const puppeteer = require('puppeteer');

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  const page = await browser.newPage();

  await page.goto('http://localhost:3101/products/siux-black-carbon-revolution-3k', { waitUntil: 'networkidle0', timeout: 30000 });
  await new Promise(r => setTimeout(r, 2000));

  const result = await page.evaluate(() => {
    const allImages = document.querySelectorAll('img');
    const broken = [];

    allImages.forEach((img, i) => {
      const src = img.getAttribute('src') || '';
      if (src === '') {
        // Get ancestors
        let el = img;
        const path = [];
        while (el && el.tagName !== 'BODY') {
          let selector = el.tagName.toLowerCase();
          if (el.id) selector += '#' + el.id.substring(0, 40);
          else if (el.className) selector += '.' + el.className.split(' ')[0].substring(0, 25);
          path.unshift(selector);
          el = el.parentElement;
        }
        broken.push({
          index: i,
          path: path.slice(-5).join(' > ')
        });
      }
    });

    return broken;
  });

  console.log(JSON.stringify(result, null, 2));

  await browser.close();
})();
