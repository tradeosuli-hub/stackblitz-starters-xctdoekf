/**
 * Public RSS news collector. Context only — never emits signals.
 * Method rule: news parameter stays null/"blind", never invented True.
 */

import { secureGetText } from '../runtime/httpClient.js';
import { markSource } from '../runtime/sourceHealth.js';

const FEEDS = [
  { id: 'coindesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
  { id: 'cointelegraph', url: 'https://cointelegraph.com/rss' }
];

function decode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function parseRss(xml, source) {
  const items = [];
  const blocks = String(xml).split(/<item[\s>]/i).slice(1);
  for (const block of blocks.slice(0, 12)) {
    const title = decode((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
    const link = decode((block.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1]);
    const pub = decode((block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1]);
    if (!title) continue;
    items.push({
      source,
      title: title.slice(0, 220),
      link: link.startsWith('https://') ? link.slice(0, 300) : null,
      publishedAt: pub || null
    });
  }
  return items;
}

export const newsAgent = {
  id: 'news',
  group: 'context',
  role: 'news',
  contextOnly: true,
  async run({ signal }) {
    const items = [];
    const errors = [];
    for (const feed of FEEDS) {
      try {
        const xml = await secureGetText(feed.url, { signal, timeoutMs: 8000 });
        items.push(...parseRss(xml, feed.id));
      } catch (e) {
        errors.push(`${feed.id}:${e.message}`);
      }
    }
    const ok = items.length > 0;
    markSource('news', {
      mode: ok ? 'live' : 'blocked',
      label: ok ? 'LIVE' : 'BLOCKED',
      ok,
      lastOkAt: ok ? new Date().toISOString() : null,
      lastError: errors.join(' | ') || null,
      detail: `${items.length} headlines`
    });
    return {
      ok,
      contextOnly: true,
      items: items.slice(0, 16),
      errors,
      note: 'اخبار فقط زمینه است؛ پارامتر news در امتیاز سیگنال همیشه null می‌ماند'
    };
  }
};
