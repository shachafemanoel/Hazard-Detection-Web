// ============================================
// Node.js Development Server
// ============================================

const express = require('express');
const compression = require('compression');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// Enable gzip compression for all responses
app.use(compression());

// Simple .env parser for local development fallback
function loadEnv() {
    const envPath = path.join(__dirname, '.env');
    const env = {};
    if (fs.existsSync(envPath)) {
        const content = fs.readFileSync(envPath, 'utf8');
        content.split('\n').forEach(line => {
            const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
            if (match) {
                const key = match[1];
                let value = match[2] || '';
                // Remove quotes
                if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
                if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
                env[key] = value.trim();
            }
        });
    }
    return env;
}

// Serve dynamic environment variables to the frontend
app.get('/env.js', (req, res) => {
    const env = loadEnv();
    const config = {
        // Cloudinary config
        CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME || env.CLOUDINARY_CLOUD_NAME || '',
        CLOUDINARY_UPLOAD_PRESET: process.env.CLOUDINARY_UPLOAD_PRESET || env.CLOUDINARY_UPLOAD_PRESET || '',

        // Firebase config
        FIREBASE_API_KEY: process.env.FIREBASE_API_KEY || env.FIREBASE_API_KEY || '',
        FIREBASE_AUTH_DOMAIN: process.env.FIREBASE_AUTH_DOMAIN || env.FIREBASE_AUTH_DOMAIN || '',
        FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID || '',
        FIREBASE_STORAGE_BUCKET: process.env.FIREBASE_STORAGE_BUCKET || env.FIREBASE_STORAGE_BUCKET || '',
        FIREBASE_MESSAGING_SENDER_ID: process.env.FIREBASE_MESSAGING_SENDER_ID || env.FIREBASE_MESSAGING_SENDER_ID || '',
        FIREBASE_APP_ID: process.env.FIREBASE_APP_ID || env.FIREBASE_APP_ID || '',
        FIREBASE_MEASUREMENT_ID: process.env.FIREBASE_MEASUREMENT_ID || env.FIREBASE_MEASUREMENT_ID || '',

        // Mapbox config
        MAPBOX_ACCESS_TOKEN: process.env.MAPBOX_ACCESS_TOKEN || env.MAPBOX_ACCESS_TOKEN || '',
    };

    // Disable caching for env vars
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    res.type('application/javascript');
    res.send(`window.ENV = ${JSON.stringify(config)};`);
});

// Verifies the caller's Firebase ID token by reading their own users/{uid} doc through the
// Firestore REST API: Firestore rejects invalid or expired tokens, and the rules only let a
// user read their own doc, so a 200 with type == 'admin' proves an admin is calling.
async function requireAdmin(req, res, next) {
    const env = loadEnv();
    const projectId = process.env.FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID;
    const match = /^Bearer\s+([\w-]+\.([\w-]+)\.[\w-]+)$/.exec(req.get('Authorization') || '');
    if (!match) return res.status(401).json({ success: false, error: 'Missing ID token' });
    if (!projectId) return res.status(503).json({ success: false, error: 'FIREBASE_PROJECT_ID is not configured' });

    let uid;
    try {
        uid = JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8')).user_id;
    } catch {
        return res.status(401).json({ success: false, error: 'Invalid ID token' });
    }
    if (typeof uid !== 'string' || !/^[\w-]{1,128}$/.test(uid)) {
        return res.status(401).json({ success: false, error: 'Invalid ID token' });
    }

    try {
        const host = process.env.FIRESTORE_EMULATOR_HOST
            ? `http://${process.env.FIRESTORE_EMULATOR_HOST}`
            : 'https://firestore.googleapis.com';
        const url = `${host}/v1/projects/${encodeURIComponent(projectId)}` +
            `/databases/(default)/documents/users/${uid}`;
        const response = await fetch(url, { headers: { Authorization: `Bearer ${match[1]}` } });
        if (response.status === 401) return res.status(401).json({ success: false, error: 'Invalid ID token' });
        if (!response.ok) return res.status(403).json({ success: false, error: 'Forbidden' });
        const userDoc = await response.json();
        if (userDoc.fields?.type?.stringValue !== 'admin') {
            return res.status(403).json({ success: false, error: 'Forbidden' });
        }
    } catch (err) {
        console.error('[API] Admin check failed:', err);
        return res.status(503).json({ success: false, error: 'Could not verify admin' });
    }
    next();
}

// Admin API: Run Cloudinary cleanup script (Only works when running server.js locally)
app.post('/api/cleanup', requireAdmin, (req, res) => {
    const { exec } = require('child_process');

    console.log('[API] Running orphaned images cleanup...');
    const scriptPath = path.join(__dirname, 'admin-tools');

    exec('npm run cleanup', { cwd: scriptPath }, (error, stdout, stderr) => {
        if (error) {
            console.error('[API] Cleanup error:', error);
            console.error(stderr);
            return res.status(500).json({ success: false, error: 'Failed to run cleanup' });
        }

        const match = stdout.match(/Successfully deleted:\s*(\d+)/);
        const deletedCount = match ? parseInt(match[1]) : 0;

        console.log(`[API] Cleanup finished. Deleted ${deletedCount} images.`);
        res.json({ success: true, deletedCount });
    });
});

// Fix MIME type for .webmanifest (Express already handles .js correctly)
app.use((req, res, next) => {
    if (req.path.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json');
    }
    next();
});

// Serve only the public web app. The project root also holds admin-tools (incl. the
// service-account key), the iOS app, model sources and config, which must never be served.
const PUBLIC_DIRS = ['assets', 'css', 'js', 'pages'];
const PUBLIC_FILES = ['index.html', 'manifest.json', 'sw.js', 'firebase-config.js'];

PUBLIC_DIRS.forEach(dir => app.use(`/${dir}`, express.static(path.join(__dirname, dir))));
PUBLIC_FILES.forEach(file => app.get(`/${file}`, (req, res) => res.sendFile(path.join(__dirname, file))));

// Catch-all route for SPA navigation
// Static asset extensions (non-HTML) that are not found should return 404,
// NOT index.html – otherwise the browser gets HTML where it expects JS/CSS
// and throws: Uncaught SyntaxError: Unexpected token '<'
const STATIC_ASSET_RE = /\.(js|mjs|css|json|webmanifest|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|mp4|webm|map)$/i;

app.get(/^.*$/, (req, res) => {
    if (STATIC_ASSET_RE.test(req.path)) {
        // Return a clear 404 for missing static assets
        return res.status(404).type('text/plain').send(`404 – Not Found: ${req.path}`);
    }
    // HTML navigation – serve the SPA shell
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
    console.log(`\n  🚀 Hazard Detection Web`);
    console.log(`  ➜ Port:    ${PORT}`);
    console.log(`  ➜ Local:   http://localhost:${PORT}`);
    console.log(`  ➜ Env vars enabled dynamically\n`);
});
