/* 100yd Sync Service Worker
   方針：本番(HTTPS)は「キャッシュ優先」＝ユーザーが同意するまでアプリのバージョンを固定する（サイレント更新をしない）。
        新バージョンは waiting のまま待機し、ページ側の「更新する」操作（SKIP_WAITING メッセージ）で初めて適用する。
        localhost/127.0.0.1（開発）は「ネットワーク優先」＝編集が即反映。
   ★リリースごとに CACHE の版数を上げること（新SWのinstallを発火させるため）。 */
const CACHE = '100yd-sync-3.26';
const TILES = '100yd-tiles'; /* v3.10 地理院の写真タイル専用。版に紐づけない＝リリースのたびに消さない */
const SHARE = '100yd-share'; /* ★v3.23 共有シートで届いたファイルの一時置き場。版に紐づけない＝リリースのたびに消さない */
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './courses-bundled.json'];
const DEV = self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1';

self.addEventListener('install', e => {
  // 自動 skipWaiting はしない（＝同意制）。新版のアセットだけ先にキャッシュしておく。
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).catch(() => {}));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== TILES && k !== SHARE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ページからの「更新する」指示で初めて有効化
self.addEventListener('message', e => { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  const req = e.request;
  let url; try { url = new URL(req.url); } catch (x) { return; }
  /* ★v3.23 共有シート（Web Share Target）で届いたファイルを受ける。
     Android の相棒アプリから「共有 → 100yd Sync」で POST が飛んでくる。
     GitHub Pages は静的なので受け手はここしかない。中身を SHARE キャッシュに置いてから
     index.html?shared=1 へ送り返し、ページ側が拾って取り込みの確認画面を出す。
     ★保存するのは「共有で届いたファイル1件」だけ。既存の記録（localStorage）には一切触らない。 */
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const fd = await req.formData();
        const list = fd.getAll('file').filter(x => x && typeof x.text === 'function' && x.size > 0);
        /* 録音(.m4a)などが一緒に来ても、ラウンドの .json を優先して拾う */
        const f = list.find(x => /\.json$/i.test(x.name || '')) || list[0];
        if (f) {
          const txt = await f.text();
          const c = await caches.open(SHARE);
          await c.put('./__shared__', new Response(txt, { headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Shared-Name': encodeURIComponent(f.name || ''),
            'X-Shared-Count': String(list.length)
          } }));
        }
      } catch (x) { /* 受け取れなくてもアプリは開く。ページ側が「届きませんでした」を出す */ }
      return Response.redirect(new URL('./index.html?shared=1', self.location).href, 303);
    })());
    return;
  }
  if (req.method !== 'GET') return;
  // v3.10 地理院の写真タイルは専用キャッシュへ（本体の版を上げても消さない＝電波の弱いコースでも地図が出る）
  if (url.hostname === 'cyberjapandata.gsi.go.jp') {
    e.respondWith(
      caches.open(TILES).then(c => c.match(req).then(hit => hit ||
        fetch(req).then(res => { if (res && res.ok) { c.put(req, res.clone()); } return res; })
      )).catch(() => fetch(req))
    );
    return;
  }
  // 自分のところ以外は触らない（外部への通信をSWが横取りしない）
  if (url.origin !== self.location.origin) return;
  if (DEV) {
    // 開発：ネットワーク優先（編集が即反映）。失敗時のみキャッシュ。
    e.respondWith(
      fetch(req).then(res => { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); return res; })
        .catch(() => caches.match(req))
    );
    return;
  }
  /* ★v3.23 共有から戻ってきた index.html?shared=1 は、キャッシュの本体をそのまま出す。
     クエリ付きだと caches.match が外れて取りに行き、同意前の新しい版が降ってきてしまうため。 */
  if (url.search && url.pathname.endsWith('/index.html')) {
    e.respondWith(caches.match('./index.html').then(r => r || fetch(req)));
    return;
  }
  // 本番：キャッシュ優先（同意するまで版を固定）。未キャッシュはネットワーク→保存。
  e.respondWith(
    caches.match(req).then(r => r || fetch(req).then(res => { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); return res; })
      .catch(() => caches.match('./index.html')))
  );
});
