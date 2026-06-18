const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const jobId = process.argv[2] || 'job-2026-03-12T15-08-56-873cfca4';
const PORT = 3101;

const jobDir = path.join(__dirname, '..', '..', 'templates', 'jobs', jobId);
const templatePath = path.join(jobDir, 'template', 'template_v1.html');
const hydratePath = path.join(jobDir, 'template', 'hydrate.js');
const manifest = JSON.parse(fs.readFileSync(path.join(jobDir, 'manifest.json'), 'utf8'));
const shop = new URL(manifest.urls[0]).hostname;

let html = fs.readFileSync(templatePath, 'utf8');
if (fs.existsSync(hydratePath)) {
  html = html.replace('</body>', `<script>\n${fs.readFileSync(hydratePath, 'utf8')}\n</script>\n</body>`);
}

http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname.endsWith('.json')) {
    https.get({
      hostname: shop,
      path: url.pathname,
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
    }, apiRes => {
      res.writeHead(apiRes.statusCode, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      apiRes.pipe(res);
    }).on('error', e => { res.writeHead(500); res.end(e.message); });
    return;
  }

  if (url.pathname.startsWith('/products/')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
    return;
  }

  res.writeHead(302, { 'Location': '/products/siux-black-carbon-revolution-3k' });
  res.end();
}).listen(PORT, () => {
  console.log(`\nTemplate server for ${shop} running at:`);
  console.log(`  http://localhost:${PORT}/products/siux-black-carbon-revolution-3k`);
  console.log(`  http://localhost:${PORT}/products/papa-drop-shot-conqueror-control-dp304006`);
  console.log(`\nPress Ctrl+C to stop\n`);
});
