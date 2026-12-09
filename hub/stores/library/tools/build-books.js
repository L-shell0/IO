// Rebuilds books/ from Project Gutenberg plain text: node hub/stores/library/tools/build-books.js
// Downloads each book, strips the Gutenberg boilerplate, splits chapters and writes LLM-friendly markdown.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'books');
const SMALL = new Set(['a', 'an', 'and', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to']);
const title = s => s.replace(/\.$/, '').toLowerCase().replace(/(^|[\s(-])(\p{L})(\p{L}*)/gu,
  (m, pre, a, rest, off) => pre + (off > 0 && SMALL.has(a + rest) ? a : a.toUpperCase()) + rest);

const BOOKS = [
  { id: 'flatland', gutenberg: 201, title: 'Flatland: A Romance of Many Dimensions', author: 'Edwin A. Abbott', year: 1884,
    heading: /^Section (\d+)\.\s+(.+)$/, last: 6, label: n => `Section ${n}` },
  { id: 'origin-of-species', gutenberg: 1228, title: 'On the Origin of Species (chapters 1-3)', author: 'Charles Darwin', year: 1859,
    heading: /^CHAPTER (I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII|XIII|XIV)\.$/, titleOnNextLines: true, last: 3, label: n => `Chapter ${n}` },
  { id: 'art-of-war', gutenberg: 132, title: 'The Art of War (Lionel Giles translation)', author: 'Sun Tzu', year: 1910,
    heading: /^Chapter ([IVX]+)\.\s+(.+)$/, last: 13, label: n => `Chapter ${n}` },
];

const words = text => text.split(/\s+/).filter(Boolean).length;
const roman = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12, XIII: 13, XIV: 14 };
const unwrap = lines => lines.join('\n').split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');

async function build(book) {
  const url = `https://www.gutenberg.org/cache/epub/${book.gutenberg}/pg${book.gutenberg}.txt`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  const all = (await res.text()).replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
  const end = all.findIndex(l => l.startsWith('*** END OF'));
  const lines = all.slice(all.findIndex(l => l.startsWith('*** START OF')) + 1, end < 0 ? undefined : end);
  // The table of contents repeats headings; the real heading is the last occurrence of each number.
  const heads = new Map();
  lines.forEach((line, i) => {
    const m = book.heading.exec(line.trim());
    if (!m) return;
    const number = roman[m[1]] ?? Number(m[1]);
    let name = m[2] ?? '';
    if (book.titleOnNextLines) for (let j = i + 1; lines[j]?.trim(); j++) name += ` ${lines[j].trim()}`;
    else for (let j = i + 1; name && lines[j]?.trim(); j++) name += ` ${lines[j].trim()}`;
    heads.set(number, { i, name: title(name.trim().replace(/\s+/g, ' ')), number });
  });
  const ordered = [...heads.values()].sort((a, b) => a.i - b.i);
  const dir = join(OUT, book.id);
  mkdirSync(dir, { recursive: true });
  const chapters = [];
  for (const [k, head] of ordered.entries()) {
    if (head.number > book.last) break;
    const next = ordered[k + 1]?.i ?? lines.length;
    let body = lines.slice(head.i + 1, next);
    if (book.titleOnNextLines) {
      // The title follows the heading as a separate block; it is already in head.name.
      while (body[0]?.trim() === '') body = body.slice(1);
      const blank = body.findIndex(l => !l.trim());
      body = body.slice(blank < 0 ? 0 : blank);
    }
    const text = unwrap(body);
    const file = `${String(head.number).padStart(2, '0')}.md`;
    const heading = `# ${book.label(head.number)}. ${head.name}`;
    const count = words(text);
    const source = `words: ${count} | book: ${book.title} by ${book.author} | source: Project Gutenberg #${book.gutenberg} (public domain) ${url}`;
    writeFileSync(join(dir, file), `${source}\n\n${heading}\n\n${text}\n`);
    chapters.push({ number: head.number, title: head.name, words: count, file: `${book.id}/${file}` });
  }
  const { heading, last, label, titleOnNextLines, ...meta } = book;
  return { ...meta, license: 'Public domain (Project Gutenberg)', chapters };
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const index = [];
for (const book of BOOKS) index.push(await build(book));
writeFileSync(join(OUT, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
for (const b of index) console.log(b.id, b.chapters.length, 'chapters', b.chapters.reduce((n, c) => n + c.words, 0), 'words');
