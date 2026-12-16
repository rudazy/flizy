/**
 * The link-preview image (web/lib/seo.ts OG_IMAGE): the file exists, its real
 * size matches what the metadata declares, it is the 1200x630 the big link
 * cards use, and it stays small enough for WhatsApp to show it. The structured
 * data names the same image.
 *
 * Run: node --test test/ogImage.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');

/** Width and height from a JPEG's start-of-frame marker. */
function jpegSize(buf) {
  assert.equal(buf.readUInt16BE(0), 0xffd8, 'not a JPEG');
  let i = 2;
  while (i < buf.length) {
    const marker = buf.readUInt16BE(i);
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error('no frame marker');
}

describe('the link-preview image', () => {
  const seo = read('lib/seo.ts');
  const url = /url: '([^']+)'/.exec(seo.slice(seo.indexOf('export const OG_IMAGE')))[1];
  const width = Number(/width: (\d+)/.exec(seo.slice(seo.indexOf('export const OG_IMAGE')))[1]);
  const height = Number(/height: (\d+)/.exec(seo.slice(seo.indexOf('export const OG_IMAGE')))[1]);
  const file = path.join(WEB, 'public', url);

  it('exists, and its real size is the size the metadata declares', () => {
    assert.ok(fs.existsSync(file), `${url} is missing from web/public`);
    assert.deepEqual(jpegSize(fs.readFileSync(file)), { width, height });
  });

  it('is 1200x630, the size the big link cards use', () => {
    assert.deepEqual([width, height], [1200, 630]);
  });

  it('stays under 300 KB, so WhatsApp shows the preview', () => {
    assert.ok(fs.statSync(file).size < 300 * 1024, `${url} is ${fs.statSync(file).size} bytes`);
  });

  it('the structured data names the same image', () => {
    assert.match(read('components/JsonLd.tsx'), /image: `\$\{origin\}\$\{OG_IMAGE\.url\}`,/);
  });
});
