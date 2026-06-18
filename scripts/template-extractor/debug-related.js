const puppeteer = require('puppeteer');

(async () => {
  const browser = await puppeteer.launch({ headless: true });

  const p1 = await browser.newPage();
  await p1.setViewport({ width: 1400, height: 2000 });
  await p1.goto('http://localhost:3101/products/siux-black-carbon-revolution-3k', { waitUntil: 'networkidle0' });
  await new Promise(r => setTimeout(r, 3000));

  const result = await p1.evaluate(() => {
    // Find the "You may like" or related sections
    const featuredHeader = document.querySelector('.featured-header');
    const sectionContainer = featuredHeader ? (featuredHeader.closest('section') || featuredHeader.parentElement) : null;

    // Find all card items in that section
    const cards = sectionContainer ? sectionContainer.querySelectorAll('.card, .product-card, [class*="card"]') : [];

    // Check images in cards
    const cardInfo = [];
    for (let i = 0; i < Math.min(5, cards.length); i++) {
      const card = cards[i];
      const img = card.querySelector('img');
      cardInfo.push({
        cardClass: card.className.substring(0, 40),
        hasImg: img !== null,
        imgSrc: img ? img.src.substring(0, 60) : 'NO SRC',
        imgAlt: img ? img.alt.substring(0, 30) : 'NO ALT'
      });
    }

    return {
      hasFeaturedHeader: featuredHeader !== null,
      sectionClass: sectionContainer ? sectionContainer.className.substring(0, 60) : 'NONE',
      cardCount: cards.length,
      cards: cardInfo
    };
  });

  console.log(JSON.stringify(result, null, 2));

  await browser.close();
})();
