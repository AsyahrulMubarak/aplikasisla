'use strict';
const fs = require('node:fs');
const path = require('node:path');

function branchSource(file) {
  if (!['code.js', 'coderaha.js.txt'].includes(file)) throw Error('Unknown branch source');
  return ['branch.gs', '../sales-claims-backend.gs'].map(name =>
    fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r\n/g, '\n')
  ).join('\n');
}

// Deliberately not configurable from process.env or a local Apps Script export.
const attendanceFixture = Object.freeze({
  restUrl: 'https://attendance.test/rest/v1/',
  apiKey: 'test-only',
  publicKey: 'test-public',
  storageKey: 'sb_secret_fixture-only',
  bucket: 'sla-attendance-private',
  locations: { Kendari: { lat: 1, lon: 2 }, Raha: { lat: 3, lon: 4 } }
});

module.exports = { branchSource, attendanceFixture };
