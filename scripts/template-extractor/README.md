# mBoost Template Extractor

Extracts reusable templates from rendered pages using differential analysis.

## How It Works

1. Provide 2-3 URLs from the same page type (e.g., 3 different product pages)
2. The tool renders all pages with Puppeteer
3. Compares the HTML to find positions that differ = dynamic content
4. Cross-references with JSON-LD structured data to name placeholders
5. Outputs a clean template with placeholders + fetch code

## VPS Installation

```bash
# Create directory
sudo mkdir -p /opt/mboost/template-extractor
cd /opt/mboost/template-extractor

# Copy files (from your local machine)
scp -r /Users/adrianmoss/Code/mBoost/scripts/template-extractor/* user@your-vps:/opt/mboost/template-extractor/

# Install dependencies
npm install

# Install Puppeteer dependencies (Debian/Ubuntu)
sudo apt-get update
sudo apt-get install -y \
  ca-certificates \
  fonts-liberation \
  libappindicator3-1 \
  libasound2 \
  libatk-bridge2.0-0 \
  libatk1.0-0 \
  libcups2 \
  libdbus-1-3 \
  libdrm2 \
  libgbm1 \
  libnspr4 \
  libnss3 \
  libx11-xcb1 \
  libxcomposite1 \
  libxdamage1 \
  libxrandr2 \
  xdg-utils

# Test it works
node extract-template.js '["https://example-shop.com/products/item-1", "https://example-shop.com/products/item-2"]'
```

## n8n Workflow Setup

1. Import `n8n-workflow-template-extractor.json` into n8n
2. Update the Execute Command node path if different from `/opt/mboost/template-extractor`
3. Activate the workflow

## API Usage

```bash
# POST to the webhook
curl -X POST https://your-n8n-instance/webhook/extract-template \
  -H "Content-Type: application/json" \
  -d '{
    "urls": [
      "https://shop.example.com/products/shoe-a",
      "https://shop.example.com/products/shoe-b",
      "https://shop.example.com/products/shoe-c"
    ]
  }'
```

## Response Format

```json
{
  "success": true,
  "template": "<!DOCTYPE html>...<h1>{{product.title}}</h1>...",
  "fetchCode": "(function() { ... })();",
  "dynamicPositions": [
    {
      "path": "html > body > main > h1.product-title",
      "placeholder": "{{product.title}}",
      "sampleValues": ["Shoe A", "Shoe B", "Shoe C"]
    }
  ],
  "metadata": {
    "pagesAnalyzed": 3,
    "dynamicPositionsFound": 12,
    "platform": "shopify",
    "baseUrl": "https://shop.example.com/products/shoe-a"
  }
}
```

## Placeholder Naming

| Source | Priority |
|--------|----------|
| JSON-LD field match | Highest - exact mapping |
| Pattern matching (price, title, etc.) | Medium |
| Fallback `{{DYNAMIC_CONTENT}}` | Lowest - needs manual naming |

## Bloat Removal

The tool automatically strips:
- Analytics (GA, GTM, Facebook Pixel, Hotjar, etc.)
- Chat widgets (Intercom, Drift, Crisp, etc.)
- Cookie consent banners
- Shopify admin elements
- Tracking scripts and data attributes

## Next Steps After Extraction

1. Review `dynamicPositions` - rename any `{{DYNAMIC_CONTENT}}` placeholders
2. Add the `fetchCode` to the template or modify for your data source
3. Insert empty mBoost content slots using the visual editor
4. Upload to mBoost as a pre-rendered template

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Puppeteer launch fails | Install Chromium dependencies (see above) |
| Pages timeout | Increase timeout in extract-template.js |
| Too few dynamic positions | Pages may be too different (wrong template type) |
| Too many dynamic positions | Pages have random elements (timestamps, ads) |
