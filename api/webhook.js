import crypto from 'crypto';
import { App } from '@octokit/app';
import { kv } from '@vercel/kv';

// Fungsi untuk validasi signature webhook GitHub (keamanan agar hanya GitHub yang bisa akses)
function verifySignature(req, body) {
  const signature = req.headers['x-hub-signature-256'];
  const secret = process.env.GITHUB_WEBHOOK_SECRET;

  if (!signature || !secret) {
    return false;
  }

  const hmac = crypto.createHmac('sha256', secret);
  const digest = 'sha256=' + hmac.update(body).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(digest));
}

export default async (req, res) => {
  // Hanya melayani POST request dari GitHub Webhook
  if (req.method !== 'POST') {
    return res.status(405).send('Method Not Allowed');
  }

  const rawBody = JSON.stringify(req.body);
  
  // Validasi Webhook Secret jika dikonfigurasi
  if (process.env.GITHUB_WEBHOOK_SECRET && !verifySignature(req, rawBody)) {
    return res.status(401).send('Mismatched Signature');
  }

  const event = req.headers['x-github-event'];
  const payload = req.body;

  // Kita hanya memproses event pull_request untuk aksi 'opened' atau 'synchronize' (push baru di PR)
  if (event === 'pull_request' && (payload.action === 'opened' || payload.action === 'synchronize')) {
    const prNumber = payload.pull_request.number;
    const repoFullName = payload.repository.full_name; // format: 'owner/repo'
    const installationId = payload.installation.id;

    console.log(`Menerima event PR #${prNumber} di repository ${repoFullName}`);

    try {
      // Inisialisasi Octokit App dengan App ID & Private Key dari Environment
      const app = new App({
        appId: process.env.GITHUB_APP_ID,
        privateKey: process.env.GITHUB_PRIVATE_KEY.replace(/\\n/g, '\n'), // Handle format newlines
      });

      // Dapatkan token akses dinamis (Installation Access Token) untuk repo target
      const octokit = await app.getInstallationOctokit(installationId);

      const owner = payload.repository.owner.login;
      const repo = payload.repository.name;

      // Rate limit check using Vercel KV
      const today = new Date().toISOString().split('T')[0];
      const limitKey = `ratelimit:${payload.repository.id}:${today}`;

      let requestCount = 0;
      try {
        requestCount = (await kv.get(limitKey)) || 0;
      } catch (kvErr) {
        console.error('Gagal mengambil data dari KV, melanjutkan tanpa limit:', kvErr);
      }

      if (requestCount >= 10) {
        console.log(`Rate limit tercapai untuk repository ${repoFullName} (${requestCount}/10).`);
        await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
          owner,
          repo,
          issue_number: prNumber,
          body: `⚠️ **Rate Limit Terlampaui (10/10):** Repositori ini telah mencapai batas maksimal 10 request review per hari untuk penggunaan publik. Silakan coba lagi besok!`,
        });
        return res.status(429).send('Rate limit exceeded for this repository.');
      }

      // Tingkatkan hit count
      try {
        await kv.incr(limitKey);
        if (requestCount === 0) {
          await kv.expire(limitKey, 86400); // 24 jam (86400 detik)
        }
      } catch (kvErr) {
        console.error('Gagal memperbarui data di KV:', kvErr);
      }

      // 1. Ambil diff perubahan kode langsung dari GitHub API
      console.log(`Mengambil diff dari GitHub API...`);
      const { data: diffData } = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
        owner,
        repo,
        pull_number: prNumber,
        headers: {
          accept: 'application/vnd.github.v3.diff',
        },
      });

      if (!diffData || diffData.trim() === '') {
        console.log('Tidak ada perubahan kode yang signifikan.');
        return res.status(200).send('No significant code changes found.');
      }

      // Batasi diff maksimal 8000 karakter agar aman di limit token/TPM Groq
      let gitDiff = diffData;
      const maxDiffLength = 8000;
      if (gitDiff.length > maxDiffLength) {
        gitDiff = gitDiff.substring(0, maxDiffLength) + "\n\n[Diff dipotong karena melebihi batas karakter...]";
      }

      // 2. Siapkan prompt untuk Groq AI. Minta AI memberikan tag keputusan kelayakan merge.
      const prompt = `Kamu adalah AI Code Reviewer profesional. Gunakan Bahasa Indonesia.
Analisis perubahan kode berikut dan berikan review terstruktur dengan format:

## 📋 Ringkasan Perubahan
## 🐛 Potensi Bug / Masalah
## 💡 Saran Optimasi
## ✅ Kesimpulan

Setelah memberikan ulasan di atas, kamu wajib menulis status akhir kelayakan merge di baris paling bawah sendiri dengan ketentuan:
- Tulis **[STATUS: MERGE_READY]** jika perubahan kode AMAN dari bug kritis, masalah keamanan besar, atau error fatal.
- Tulis **[STATUS: BLOCK]** jika terdapat bug kritis, celah keamanan parah, atau kesalahan logika fatal yang wajib diperbaiki terlebih dahulu sebelum dimerge.

Berikut adalah perubahan kodenya (Git Diff):
\`\`\`diff
${gitDiff}
\`\`\`

Berikan respon dalam format Markdown yang rapi. Jangan bertele-tele, langsung pada intinya.`;

      // 3. Panggil Groq API
      console.log('Mengirim diff ke Groq AI...');
      const groqResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'meta-llama/llama-4-scout-17b-16e-instruct',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.2,
        }),
      });

      if (!groqResponse.ok) {
        const errorText = await groqResponse.text();
        throw new Error(`Groq API Error: ${groqResponse.status} - ${errorText}`);
      }

      const groqData = await groqResponse.json();
      let aiReview = groqData.choices[0].message.content;

      // Cek keputusan merge dari tag AI
      const isMergeReady = aiReview.includes('[STATUS: MERGE_READY]');
      
      // Bersihkan tag status agar tidak mengotori review yang dibaca user
      aiReview = aiReview
        .replace('[STATUS: MERGE_READY]', '')
        .replace('[STATUS: BLOCK]', '')
        .trim();

      // Tambahkan footer bot
      const finalComment = `${aiReview}\n\n---\n*Reviewed by GeetForge 🤖*`;

      // 4. Kirim Komentar Review ke Pull Request target
      console.log('Mengirim komentar review ke GitHub PR...');
      
      await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
        owner,
        repo,
        issue_number: prNumber,
        body: finalComment,
      });

      // 5. Lakukan merge otomatis jika AI menyatakan aman ([STATUS: MERGE_READY])
      if (isMergeReady) {
        console.log(`AI menyatakan kode aman. Memulai proses Auto-Merge untuk PR #${prNumber}...`);
        try {
          await octokit.request('PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge', {
            owner,
            repo,
            pull_number: prNumber,
            commit_title: `GeetForge Auto-Merge PR #${prNumber}`,
            commit_message: `PR auto-merged successfully after AI code review.\n\nCo-authored-by: geetforge[bot] <4220914+geetforge[bot]@users.noreply.github.com>`,
            merge_method: 'merge' // Pilihan: 'merge', 'squash', atau 'rebase'
          });
          console.log(`Auto-merge PR #${prNumber} berhasil!`);
        } catch (mergeErr) {
          console.error(`Gagal melakukan merge otomatis: ${mergeErr.message}. Pastikan izin 'Contents: Read & Write' sudah diaktifkan di GitHub App.`);
          // Kirim komentar pemberitahuan jika gagal merge karena kendala izin/konflik
          await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
            owner,
            repo,
            issue_number: prNumber,
            body: `⚠️ **Gagal melakukan Auto-Merge otomatis:**\n\`${mergeErr.message}\`\n\n*Silakan periksa konflik kode atau pastikan izin **Contents: Read & Write** sudah diaktifkan pada pengaturan GitHub App.*`,
          });
        }
      } else {
        console.log(`PR #${prNumber} diblokir oleh AI dari merge otomatis. Menunggu perbaikan kode.`);
      }

      console.log('Sukses memberikan ulasan!');
      return res.status(200).send('Successfully processed review.');
    } catch (err) {
      console.error('Error saat memproses review:', err);
      return res.status(500).send(`Internal Error: ${err.message}`);
    }
  }

  return res.status(200).send('Ignored event (not an opened/sync PR).');
};
