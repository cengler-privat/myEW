/**
 * Silber EW & Fibo Pilot – Service Worker
 * - Cached App-Shell für schnelle Ladezeiten & Offline-Installierbarkeit (GitHub Pages)
 * - Fängt PWA Share-Target POST-Anfragen (/share-target) ab, legt geteilte Chart-Bilder
 *   in IndexedDB ab und leitet auf ./?shared=1 weiter.
 */

const CACHE_NAME = "silber-ew-shell-v71";
const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512.svg",
];

const SHARE_DB_NAME = "silber-ew-share-db";
const SHARE_STORE_NAME = "shared-payload";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeSharedPayload(payload) {
  const db = await openShareDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, "readwrite");
    tx.objectStore(SHARE_STORE_NAME).put(payload, "latest");
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const rawFiles = formData.getAll("charts");
    const title = String(formData.get("title") || "").trim();
    const text = String(formData.get("text") || "").trim();

    const files = [];
    for (const item of rawFiles) {
      if (item && typeof item.arrayBuffer === "function" && item.size > 0) {
        const buffer = await item.arrayBuffer();
        files.push({
          name: item.name || `shared-chart-${files.length + 1}.jpg`,
          type: item.type || "image/jpeg",
          buffer,
        });
      }
    }

    await storeSharedPayload({
      receivedAt: Date.now(),
      title,
      text,
      files,
    });
  } catch (err) {
    console.error("[SW] Share-Target Fehler:", err);
  }

  const redirectUrl = new URL("./?shared=1", self.registration.scope).href;
  return Response.redirect(redirectUrl, 303);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 1. PWA Share-Target abfangen
  if (request.method === "POST" && url.pathname.endsWith("/share-target")) {
    event.respondWith(handleShareTarget(request));
    return;
  }

  // 2. Nur GET-Requests aus eigener Origin cachen (Worker-API niemals cachen)
  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  // 3. Network-first für HTML/JS/CSS (damit Updates sofort ankommen), Cache-Fallback offline
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200 && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || caches.match("./index.html")))
  );
});
