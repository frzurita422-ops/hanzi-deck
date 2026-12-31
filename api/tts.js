export default async function handler(req, res) {
  const text = (req.query.q || '').toString().trim();
  if (!text || text.length > 100) {
    res.status(400).json({ error: 'Missing or invalid text parameter' });
    return;
  }

  try {
    const url =
      'https://translate.google.com/translate_tts?ie=UTF-8&tl=zh-CN&client=tw-ob&q=' +
      encodeURIComponent(text);

    const upstream = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Referer: 'https://translate.google.com/',
      },
    });

    if (!upstream.ok) {
      res.status(502).json({ error: 'TTS upstream failed', status: upstream.status });
      return;
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, s-maxage=31536000, max-age=31536000, immutable');
    res.status(200).send(buffer);
  } catch (err) {
    res.status(500).json({ error: 'TTS proxy error' });
  }
}
