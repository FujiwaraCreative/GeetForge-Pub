# GeetForge 🤖 — AI Code Reviewer & Auto-Merge Bot

**GeetForge** adalah bot asisten peninjau kode (*code reviewer*) otomatis berbasis GitHub App yang berjalan menggunakan serverless function Vercel. Ditenagai oleh **AI Model Llama 4 Scout**.

Setiap kali ada *Pull Request* (PR) baru, GeetForge akan langsung menganalisis perubahan kode (*git diff*), memberikan komentar ulasan terstruktur dalam Bahasa Indonesia, dan otomatis melakukan *auto-merge* jika kode dinyatakan aman.

---

## ✨ Fitur Utama

1.  **Analisis Kode Cerdas:** Menggunakan model **Llama 4 Scout (17B)** untuk mereview fungsionalitas, potensi bug, dan saran optimasi kode.
2.  **Auto-Merge Aman:** Melakukan merge otomatis ke target branch jika hasil analisis AI memberikan tag kelayakan `[STATUS: MERGE_READY]`.
3.  **Tanggapan Terstruktur:** Ulasan disajikan dalam format Markdown yang rapi (Ringkasan Perubahan, Potensi Bug, Saran Optimasi, dan Kesimpulan).

## 🔒 Kebijakan Pembatasan Penggunaan (Rate Limiting)

Untuk menjaga keberlangsungan kuota model AI ini, GeetForge membatasi pemrosesan webhook dengan ketentuan:
*   Maksimal **10 request PR per hari per repositori (sementara)** (`payload.repository.id`).
*   Jika limit telah tercapai, GeetForge akan:
    1.  Mengirimkan komentar pemberitahuan ke PR target agar pemilik repositori mengetahui kuota hari ini telah habis.
    2.  Menghentikan eksekusi review (tidak mengirimkan request ke API Groq).
    3.  Mengembalikan respons HTTP status `429 Too Many Requests`.
*   Data hit-rate limit disimpan secara efisien di Redis menggunakan key dengan waktu kedaluwarsa (TTL) otomatis selama **24 jam**.

---

## 🎁 Support Me
If you like this app and you want to support the development - please consider to donate by [QRIS](https://github.com/DhamarPutra/db_image/blob/main/support.jpeg?raw=true). Any donations are greatly appreciated.

---

## 📝 Lisensi
Proyek ini bersifat open-source. Anda dipersilakan untuk menyalin, memodifikasi, dan mendeploy bot ini untuk penggunaan pribadi maupun organisasi Anda.
