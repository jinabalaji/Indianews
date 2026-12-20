const FEEDS = [
  { name: 'The Hindu', url: 'https://www.thehindu.com/news/national/feeder/default.rss' },
  { name: 'NDTV', url: 'https://feeds.feedburner.com/ndtvnews-india-news' },
  { name: 'Times of India', url: 'https://timesofindia.indiatimes.com/rssfeeds/-2128936835.cms' },
  { name: 'Indian Express', url: 'https://indianexpress.com/section/india/feed/' },
  { name: 'Hindustan Times', url: 'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml' }
];

const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function clean(s) {
  if (!s) return '';
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decodeEntities(s);
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s);
  return s.replace(/\s+/g, ' ').trim();
}

function pick(block, tag) {
  const re = new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>', 'i');
  const m = block.match(re);
  return m ? clean(m[1]) : '';
}

function parseFeed(xml, source) {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const b of blocks.slice(0, 12)) {
    const title = pick(b, 'title');
    const link = pick(b, 'link');
    if (!title || !link) continue;
    let description = pick(b, 'description');
    if (description.length > 220) description = description.slice(0, 217) + '...';
    const d = new Date(pick(b, 'pubDate'));
    items.push({
      title: title,
      link: link,
      description: description,
      date: isNaN(d.getTime()) ? '' : d.toISOString(),
      source: source
    });
  }
  return items;
}

async function loadFeed(feed) {
  try {
    const res = await fetch(feed.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; IndiaDailyNews/1.0)' }
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseFeed(xml, feed.name);
  } catch (e) {
    return [];
  }
}

async function getAllNews() {
  const lists = await Promise.all(FEEDS.map(loadFeed));
  const items = lists.flat();
  items.sort(function (a, b) {
    return (b.date ? new Date(b.date).getTime() : 0) - (a.date ? new Date(a.date).getTime() : 0);
  });
  return items;
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function handleChat(request, env) {
  if (request.method !== 'POST') return json({ error: 'Use POST' }, 405);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'Bad request' }, 400); }

  const question = String(body.question || '').trim().slice(0, 500);
  if (!question) return json({ error: 'Please type a question.' }, 400);

  const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
  const safeHistory = [];
  for (const h of history) {
    if (h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string') {
      safeHistory.push({ role: h.role, content: h.content.slice(0, 600) });
    }
  }

  if (!env.AI) {
    return json({ answer: 'DEBUG: the AI binding is missing. Check wrangler.jsonc has the ai section.' });
  }

  const news = await getAllNews();
  const headlines = news.slice(0, 25).map(function (n, i) {
    return (i + 1) + '. [' + n.source + '] ' + n.title + (n.description ? ' - ' + n.description : '');
  }).join('\n');

  const system = 'You are the friendly news assistant of the India Daily News website. ' +
    'Answer using the headlines below, which are todays latest Indian news. ' +
    'Keep answers short, clear and simple, in 2 to 5 sentences. ' +
    'If the headlines do not contain the answer, say you do not see it in todays headlines and suggest checking the news sources. ' +
    'Never invent facts. Reply in the same language the user writes in.\n\nTODAYS HEADLINES:\n' + headlines;

  const messages = [{ role: 'system', content: system }].concat(safeHistory).concat([{ role: 'user', content: question }]);

  try {
    const out = await env.AI.run(MODEL, { messages: messages, max_tokens: 400 });
    let answer = '';
    if (typeof out === 'string') answer = out;
    else if (out && typeof out.response === 'string') answer = out.response;
    else if (out && out.result && typeof out.result.response === 'string') answer = out.result.response;
    else if (out && out.choices && out.choices[0] && out.choices[0].message) answer = out.choices[0].message.content || '';
    if (!answer) return json({ answer: 'DEBUG: empty answer. Raw reply: ' + JSON.stringify(out).slice(0, 300) });
    return json({ answer: String(answer).trim() });
  } catch (e) {
    return json({ answer: 'DEBUG ERROR: ' + String(e && e.message ? e.message : e).slice(0, 300) });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/news') {
      const items = await getAllNews();
      return new Response(JSON.stringify({ items: items }), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300'
        }
      });
    }

    if (url.pathname === '/api/chat') {
      return handleChat(request, env);
    }

    return env.ASSETS.fetch(request);
  }
};
