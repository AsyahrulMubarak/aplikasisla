'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');
const assets = [
    "absen.html",
    "achievement-score.css",
    "achievement-score.js",
    "alfacom-login.webp",
    "alfacom-redesign.css",
    "attendance-colors.css",
    "depan_001.png",
    "employee-account.js",
    "fonts/Amiri-OFL.txt",
    "fonts/Amiri-Regular.ttf",
    "fonts/Inter-OFL.txt",
    "fonts/inter-latin-variable.woff2",
    "index.html",
    "installation-location.css",
    "installation-location.js",
    "invoice-followups.js",
    "invoice-reminder.js",
    "lobby-credit.css",
    "lobby-credit.js",
    "lobby-motion.js",
    "manifest.json",
    "nota.html",
    "performa.css",
    "performa.html",
    "performa.js",
    "revenue-realtime.js",
    "sales-workspace.css",
    "sales-workspace.js",
    "serial-device.css",
    "serial-device.js",
    "slipgaji.html",
    "status-pegawai.js",
    "sw.js",
    "theme.css",
    "theme.js",
    "ticket-admin-whatsapp.js",
    "ticket-assessment.css",
    "ticket-assessment.js",
    "ticket-label.js",
    "ticket-requests.css",
    "ticket-requests.js",
    "ticket-workflow.css",
    "ticket-workflow.js",
    "vendor/pdfjs/LICENSE",
    "vendor/pdfjs/pdf.min.mjs",
    "vendor/pdfjs/pdf.renderer.min.mjs",
    "vendor/pdfjs/pdf.worker.min.mjs",
    "vendor/pdfjs/standard_fonts/FoxitDingbats.pfb",
    "vendor/pdfjs/standard_fonts/FoxitFixed.pfb",
    "vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb",
    "vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb",
    "vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb",
    "vendor/pdfjs/standard_fonts/FoxitSerif.pfb",
    "vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb",
    "vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb",
    "vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb",
    "vendor/pdfjs/standard_fonts/FoxitSymbol.pfb",
    "vendor/pdfjs/standard_fonts/LICENSE_FOXIT",
    "vendor/pdfjs/standard_fonts/LICENSE_LIBERATION",
    "vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf",
    "vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf",
    "vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf",
    "vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf",
    "vendor/pdfjs/wasm/LICENSE_JBIG2",
    "vendor/pdfjs/wasm/LICENSE_OPENJPEG",
    "vendor/pdfjs/wasm/LICENSE_PDFJS_JBIG2",
    "vendor/pdfjs/wasm/LICENSE_PDFJS_OPENJPEG",
    "vendor/pdfjs/wasm/jbig2_nowasm_fallback.js",
    "vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js",
    "workspace-media.js"
];

for (const asset of assets) {
    if (!fs.statSync(path.join(root, asset)).isFile()) {
        throw new Error(`Missing frontend asset: ${asset}`);
    }
}

fs.rmSync(output, { recursive: true, force: true });
for (const asset of assets) {
    const destination = path.join(output, asset);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(root, asset), destination);
}
console.log(`Prepared ${assets.length} frontend assets.`);
