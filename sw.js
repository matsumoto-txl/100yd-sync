/* 100yd Sync Service Worker
   方針：本番(HTTPS)は「キャッシュ優先」＝ユーザーが同意するまでアプリのバージョンを固定する（サイレント更新をしない）。
        新バージョンは waiting のまま待機し、ページ側の「更新する」操作（SKIP_WAITING メッセージ）で初めて適用する。
        localhost/127.0.0.1（開発）は「ネットワーク優先」＝編集が即反映。
   ★リリースごとに CACHE の版数を上げること（新SWのinstallを発火させるため）。 */
const CACHE = '100yd-sync-3.41';
const TILES = '100yd-tiles'; /* v3.10 地理院の写真タイル専用。版に紐づけない＝リリースのたびに消さない */
const SHARE = '100yd-share'; /* ★v3.23 共有シートで届いたファイルの一時置き場。版に紐づけない＝リリースのたびに消さない */
/* ★v3.32 点検 D-2：help.html が入っていなかった。入っていないと、圏外で /help.html を開いたとき
   下の fetch の最後の .catch が index.html（アプリ本体）を返す＝URL はヘルプ・中身はアプリになる。
   ヘルプは「ラウンド中（＝電波の弱いコース）で読む」ために作ったものなので、ここに入れる。 */
const ASSETS = ['./', './index.html', './help.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './courses-bundled.json'];
const DEV = self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1';

/* ★v3.28 ブラウザのHTTPキャッシュを使わずに取り直す。
   GitHub Pages は index.html に Cache-Control: max-age=600 を付けて返す。
   そのまま addAll すると「10分以内に前の版を取っていた端末」は HTTP キャッシュの
   古い index.html を新しい CACHE に入れてしまい、SW だけ新しく中身は古い、という
   直しようのない状態で固まる（2026-12-05 に実際に起きた。transferSize=0 を実測）。 */
const fresh = u => new Request(u, { cache: 'reload' });
/* ★v3.32 点検 D-3：ここには v3.28 で塞いだ穴を開け直すフォールバックが入っていた。
     return c.addAll(ASSETS.map(fresh)).catch(() => c.addAll(ASSETS));   ← 2行目に cache:'reload' が無い
   addAll は「全部そろって成功」か「全部失敗」なので、アイコン1枚が一時的に取れなかっただけでも
   2行目に落ち、HTTP キャッシュから取り直す＝「新しい SW に古い index.html が入る」状態をまた作る。
   ★フォールバックを丸ごとやめ、取れなければ install を失敗させる形にした。理由は3つ。
   ① 新しい版を入れるのは、そもそもネットワークから取れたときだけで足りる。
      圏外で「新しい版」を入れる意味は無い（取れていないのだから中身が無い）。
   ② 失敗しても害が無い。前の SW と前のキャッシュがそのまま残り、アプリは前の版で動き続ける。
      ブラウザは次にページを開いたときに install をやり直す。
   ③ 旧コードは install 側でも .catch(() => {}) で握りつぶしており、両方失敗すると
      「中身が空のキャッシュで install 成功」になり得た。activate は古いキャッシュを消すので、
      そのまま同意すると圏外でアプリごと開けなくなる。握りつぶしもやめる。
   ※ 記録（localStorage / IndexedDB）には一切触らない。触るのは本体のキャッシュだけ。 */
function fillCache(c) {
  return c.addAll(ASSETS.map(fresh));
}

self.addEventListener('install', e => {
  // 自動 skipWaiting はしない（＝同意制）。新版のアセットだけ先にキャッシュしておく。
  // 取れなければ install を失敗させる（＝前の版のまま。次に開いたときにやり直される）。
  e.waitUntil(caches.open(CACHE).then(fillCache));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== TILES && k !== SHARE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ページからの「更新する」指示で初めて有効化
self.addEventListener('message', e => {
  const d = e.data || {}, port = (e.ports && e.ports[0]) || null;
  if (d.type === 'SKIP_WAITING') { self.skipWaiting(); return; }
  /* ★v3.28 アプリ設定の「更新を確認する」から。いま動いている SW の版を答える。
     ページの APP_VERSION と食い違っていれば「中身だけ古い」状態＝上の罠を踏んだ端末。 */
  if (d.type === 'VERSION') {
    /* ★v3.29 点検#3：キャッシュの名前（＝入れた版）だけでなく、
       実際にキャッシュに入っている index.html の版も返す。この2つが食い違っていたら
       「本体だけ古い」状態そのもの。ページ側の APP_VERSION と比べる形だと、
       ページ自体が古い版なので食い違いを見逃していた。 */
    e.waitUntil((async () => {
      let html = null;
      try {
        const c = await caches.open(CACHE);
        const r = await c.match('./index.html');
        if (r) { const m = (await r.text()).match(/APP_VERSION='([0-9.]+)'/); if (m) html = m[1]; }
      } catch (x) { /* 読めなければ null のまま返す＝ページ側は「確かめられなかった」と出す */ }
      if (port) port.postMessage({ ok: true, cache: CACHE, html: html });
    })());
    return;
  }
  /* ★v3.28 その「中身だけ古い」状態の直し。本体のファイルだけ取り直す。
     触るのは CACHE だけ。TILES（地図）と SHARE（共有の一時置き場）には手を出さない。
     localStorage（記録）はそもそも SW から見えない＝絶対に触らない。 */
  if (d.type === 'REFRESH_ASSETS') {
    e.waitUntil(caches.open(CACHE)
      .then(c => c.addAll(ASSETS.map(fresh)))
      .then(() => { if (port) port.postMessage({ ok: true, cache: CACHE }); })
      .catch(err => { if (port) port.postMessage({ ok: false, err: String(err && err.message || err) }); }));
    return;
  }
});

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
