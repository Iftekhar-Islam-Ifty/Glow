const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const distDir = path.join(__dirname, 'dist');
const indexFile = path.join(distDir, 'index.html');

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Explicit route for Digital Asset Links when real file is deployed (never fall back to index.html)
app.get('/.well-known/assetlinks.json', (req, res) => {
  const assetLinksFile = path.join(distDir, '.well-known', 'assetlinks.json');
  if (!fs.existsSync(assetLinksFile)) {
    return res.status(404).type('application/json').json({ error: 'assetlinks.json not configured yet' });
  }
  return res.type('application/json').sendFile(assetLinksFile);
});
app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json').sendFile(path.join(distDir, 'manifest.webmanifest'));
});
app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(path.join(distDir, 'sw.js'));
});

app.use(express.static(distDir, { dotfiles: 'ignore' }));

// Clean standalone legal & compliance pages
for (const page of ['privacy', 'terms', 'delete-account']) {
  app.get([`/${page}`, `/${page}/`], (req, res) => {
    res.sendFile(path.join(distDir, page, 'index.html'));
  });
}

app.use((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).end();
  }
  return res.sendFile(indexFile);
});

app.listen(PORT, HOST, () => {
  console.log(`Daynoura listening at http://${HOST}:${PORT}`);
});
