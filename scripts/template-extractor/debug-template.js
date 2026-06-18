const puppeteer = require('puppeteer');

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  const page = await browser.newPage();

  await page.goto('http://localhost:3101/products/siux-black-carbon-revolution-3k', { waitUntil: 'networkidle0', timeout: 30000 });
  await new Promise(r => setTimeout(r, 2000));

  const result = await page.evaluate(() => {
    // Check all images with empty or placeholder src
    const allImages = document.querySelectorAll('img');
    const brokenImages = [];
    allImages.forEach((img, i) => {
      const src = img.getAttribute('src') || '';
      if (src === '' || src.includes('{{')) {
        brokenImages.push({
          index: i,
          src: src.substring(0, 50),
          parentClass: img.parentElement ? img.parentElement.className.substring(0, 40) : 'none'
        });
      }
    });

    // Check recommendation/featured sections
    const recSection = document.querySelector('.product-recommendations');
    const featuredHeader = document.querySelector('.featured-header');

    // Check slider buttons
    const sliderButtons = document.querySelectorAll('button.slider-arrow, .slider-button, [class*="slider"] button');

    return {
      totalImages: allImages.length,
      brokenImageCount: brokenImages.length,
      brokenImages: brokenImages.slice(0, 10),
      hasRecommendations: recSection !== null,
      hasFeaturedHeader: featuredHeader !== null,
      sliderButtonCount: sliderButtons.length
    };
  });

  console.log(JSON.stringify(result, null, 2));

  await browser.close();
})();
