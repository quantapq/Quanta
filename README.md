# Quanta

Blockchain proof-of-work post-quantum: setiap payment membawa dua tanda tangan, **ML-DSA-65** (FIPS 204) dan
**SLH-DSA-SHA2-128s** (FIPS 205). Token $QNTA launch di Robinhood Chain; nanti dijembatani satu arah ke chain Quanta.

Situs: https://quantapq.xyz · X: [@quanta_pq](https://x.com/quanta_pq)

## Menjalankan

```sh
npm install
npm run dev          # http://localhost:4310
```

Server dev menyajikan semua halaman dan menjalankan **devnet sungguhan** di `/api`: PoW scrypt, verifikasi dua
signature, mempool, faucet, dan endpoint kerja untuk miner browser. Datanya disimpan di `dev/data/chain.json`.
Hapus file itu untuk mulai dari blok 0.

| Halaman | URL | Isi |
|---|---|---|
| Landing | `/` | Hero, statistik live, rantai blok live, anatomi payment, demo PoW, prinsip, roadmap, token, FAQ |
| Explorer | `/explorer/` | Overview, blok, payment, address, pencarian instan (`/` untuk fokus) |
| Wallet | `/wallet/` | Buat (24 kata + kuis 3 kata), restore, watch-only, kirim, terima (QR + link), aktivitas, pengaturan, auto-lock |
| Faucet | `/faucet/` | 2 QNTA sekali sehari per address, struk 7 konfirmasi |
| Miner | `/miner/` | Mining scrypt di Web Worker, jumlah thread, hashrate, log |
| Break it | `/proof/` | Ambil payment asli, verifikasi kedua signature, ubah 1 bit, lalu verifikasi lagi |

## Struktur

```
dev/server.mjs              server dev + devnet (API: status, blok, payment, akun, pencarian, faucet, kerja miner, admin)
web/
  index.html                landing
  explorer/ faucet/ miner/ proof/ wallet/
  assets/css/kit.css        design system (token, tipografi, label section, link, tombol, form, tabel, section gelap)
  assets/css/home.css app.css wallet.css
  assets/js/config.js       NAMA, TICKER, LINK: ganti brand di sini
  assets/js/site.js         header, menu layar penuh, footer, animasi reveal, helper API dan format
  assets/js/ribbon.js       visual WebGL: strands (chrome), streaks (cahaya di gelap), vortex (sutra)
  assets/js/protocol.js     protokol Quanta: address, payment v1/v2, tanda tangan, header blok, PoW
  assets/js/wallet-worker.js  kunci privat hanya ada di sini (dihapus saat lock)
  assets/js/mine-worker.js proof-worker.js
```

## Protokol (v1, devnet)

- Address: `0x` + `sha256("Quanta address v1\n" || pk ML-DSA || pk SLH-DSA)`
- Payment v1 (membawa kunci publik) 13.210 byte; v2 (kunci sudah tercatat di chain) 11.258 byte
- Pesan yang ditandatangani: `"Quanta payment v1\n" + nama network + "\n" + genesis id + field`
- Blok: header 117 byte, `id = sha256("Quanta block v1\n" || header)`, PoW `scrypt(header, header, N=4096, r=8, p=1)`
- 24 kata = BIP39 English (256 bit). Kunci diturunkan dengan `SHA-512("Quanta keys v1\n…")`, tanpa HD path
- File wallet: scrypt (N=2^16) → AES-256-GCM, disimpan di `localStorage` browser

## Sebelum produksi

- **Node sungguhan.** `dev/server.mjs` hanya satu proses tanpa peer, dengan difficulty sederhana. Untuk testnet publik
  dibutuhkan node P2P yang memakai label dan parameter Quanta, lalu `API_BASE` di
  `config.js` diarahkan ke node itu.
- **Bundling.** Server dev menulis ulang import `@noble/…` menjadi `/node_modules/…`. Untuk produksi, bundle
  `web/assets/js/*.js` (termasuk worker) dengan esbuild/Vite dan host sebagai situs statis.
- **Audit.** Kode wallet dan protokol belum direview pihak luar.
- Isi `TOKEN` di `config.js` saat token diluncurkan, serta link X/GitHub/email di `BRAND`.

## Admin panel (X dan CA)

Token $QNTA launch di **Robinhood Chain**. Link X dan contract address (CA) diubah dari admin panel, tanpa edit kode:

- Buka `http://localhost:4310/admin/`, lalu login dengan password admin.
- Password: isi env `QUANTA_ADMIN_PASSWORD` saat menjalankan server. Kalau tidak diisi, server membuat password acak dan menyimpannya di `dev/data/admin-password.txt` (lokasinya dicetak di log saat start).
- Nilai disimpan di `dev/data/site.json` dan langsung dipakai semua halaman lewat `GET /api/site`:
  - link X di menu dan footer
  - CA (dengan tombol Copy) di hero dan di bagian $QNTA
- Kalau CA kosong, beranda menampilkan "Contract address announced at launch".
- Keamanan:
  - Login maksimal 5 kali salah per 15 menit per IP.
  - Sesi berlaku 2 jam dan token hanya disimpan di tab browser.
  - Input divalidasi di server: X harus link `x.com`/`twitter.com` atau `@nama`, CA harus `0x` + 40 hex.
- Kalau node tidak bisa dihubungi (misalnya web di-host statis), dipakai nilai cadangan dari `web/assets/js/config.js` (`BRAND.x`, `TOKEN.address`).
- Di produksi, jalankan admin hanya lewat HTTPS dan pakai password yang kuat.

## Deploy (VPS)

Server produksi memakai file di `deploy/`:

- `quanta.service`: layanan systemd. Berjalan sebagai user `quanta` di `/opt/quanta`, hanya di `127.0.0.1:4310`. Password admin dibaca dari `/etc/quanta.env`.
- `nginx-quantapq.xyz.conf`: reverse proxy untuk `quantapq.xyz` dan `www`. HTTPS ditambahkan dengan `certbot --nginx -d quantapq.xyz -d www.quantapq.xyz` setelah DNS mengarah ke VPS.

Update kode di server: `cd /opt/quanta && git pull && systemctl restart quanta`.
