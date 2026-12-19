// Service worker simples: guarda os arquivos do app para abrir offline.
// Os dados financeiros NÃO passam por aqui; o Firestore tem cache próprio.
const VERSAO = "v70";
const CACHE = `financas-${VERSAO}`;
const ARQUIVOS = [
  "./",
  "./index.html",
  "./style.css",
  "./dividas.css",
  "./contas.css",
  "./evolucao.css",
  "./painel.css",
  "./inicio.css",
  "./assistente.css",
  "./investimentos.css",
  "./vidro.css",
  "./carregando.css",
  "./app.js",
  "./firebase-config.js",
  "./js/util.js",
  "./js/icones.js",
  "./js/logo.js",
  "./js/analise.js",
  "./js/assistente.js",
  "./js/radar.js",
  "./js/dividas.js",
  "./js/calendario.js",
  "./js/contas.js",
  "./js/gastos.js",
  "./js/investimentos.js",
  "./js/esqueleto.js",
  "./js/invest-calc.js",
  "./js/invest-grafico.js",
  "./js/inicio.js",
  "./js/vazio.js",
  "./js/painel.js",
  "./js/evolucao.js",
  "./js/backend-firebase.js",
  "./js/backend-demo.js",
  "./manifest.webmanifest",
  "./fonts/inter-Regular.woff",
  "./fonts/inter-Medium.woff",
  "./fonts/inter-SemiBold.woff",
  "./fonts/inter-Bold.woff",
  "./fonts/inter-ExtraBold.woff",
  "./icons/icone.svg",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", (e) => {
  // cache: "reload" ignora o cache HTTP do navegador: a versão nova não pode misturar arquivos novos com antigos.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS.map((u) => new Request(u, { cache: "reload" })))));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((chaves) => Promise.all(chaves.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Só arquivos do próprio app; Firebase/Google ficam de fora.
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  // Rede primeiro (sempre a versão mais nova), cache como reserva offline.
  // cache: "no-cache" confere com o servidor em vez de usar a cópia do cache HTTP (o GitHub Pages guarda por 10 min).
  // Pedido de navegação não aceita opções no fetch: vai pela URL.
  const rede = req.mode === "navigate" ? fetch(req.url, { cache: "no-cache" }) : fetch(req, { cache: "no-cache" });
  e.respondWith(
    rede
      .then((res) => {
        const copia = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copia));
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match("./index.html")))
  );
});
