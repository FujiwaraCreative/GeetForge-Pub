const fs = require('fs');
const { execSync } = require('child_process');

async function run() {
  const groqApiKey = process.env.GROQ_API_KEY;
  const githubToken = process.env.GITHUB_TOKEN;
  
  if (!groqApiKey) {
    console.error("Error: GROQ_API_KEY tidak dikonfigurasi.");
    process.exit(1);
  }

  // 1. Ambil data PR dari environment GitHub
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    console.error("Error: GITHUB_EVENT_PATH tidak ditemukan. Jalankan script ini di lingkungan GitHub Actions.");
    process.exit(1);
  }
  
  const eventData = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  const prNumber = eventData.pull_request ? eventData.pull_request.number : null;
  const repo = process.env.GITHUB_REPOSITORY;

  if (!prNumber || !repo) {
    console.error("Error: Data Pull Request atau nama Repository tidak lengkap.");
    process.exit(1);
  }

  // 2. Ambil diff (perubahan kode) dari GitHub API (karena script didownload & dijalankan langsung di repo lain)
  let gitDiff = "";
  console.log(`Mengambil diff untuk PR #${prNumber} di repo ${repo}...`);
  try {
    const diffResponse = await fetch(`https://api.github.com/repos/${repo}/pulls/${prNumber}`, {
      headers: {
        "Authorization": `Bearer ${githubToken}`,
        "Accept": "application/vnd.github.v3.diff"
      }
    });

    if (!diffResponse.ok) {
      const errText = await diffResponse.text();
      throw new Error(`Gagal mengambil diff dari GitHub: ${diffResponse.status} - ${errText}`);
    }

    gitDiff = await diffResponse.text();
  } catch (err) {
    console.warn("Gagal mengambil diff via GitHub API, mencoba fallback git command...", err.message);
    try {
      gitDiff = execSync('git diff HEAD~1 HEAD').toString();
    } catch (e) {
      try {
        gitDiff = execSync('git diff --cached').toString();
      } catch (e2) {
        try {
          gitDiff = execSync('git diff').toString();
        } catch (e3) {
          gitDiff = "";
        }
      }
    }
  }

  if (!gitDiff || gitDiff.trim() === "") {
    console.log("Tidak ada perubahan kode yang signifikan untuk direview.");
    return;
  }

  // Batasi diff maksimal 8000 karakter agar aman di limit TPM/input token
  const maxDiffLength = 8000;
  if (gitDiff.length > maxDiffLength) {
    console.log(`Diff terlalu panjang (${gitDiff.length} karakter). Memotong menjadi ${maxDiffLength} karakter...`);
    gitDiff = gitDiff.substring(0, maxDiffLength) + "\n\n[Diff dipotong karena melebihi batas karakter...]";
  }

  // 3. Siapkan Prompt untuk Groq AI
  const prompt = `Kamu adalah AI Code Reviewer profesional. Gunakan Bahasa Indonesia.
Analisis perubahan kode berikut dan berikan review terstruktur dengan format:

## 📋 Ringkasan Perubahan
## 🐛 Potensi Bug / Masalah
## 💡 Saran Optimasi
## ✅ Kesimpulan

Berikut adalah perubahan kodenya (Git Diff):
\`\`\`diff
${gitDiff}
\`\`\`

Berikan respon dalam format Markdown yang rapi. Jangan bertele-tele, langsung pada intinya.`;

  // 4. Panggil Groq API
  console.log("Mengirim kode ke Groq AI (llama-3.3-70b-versatile)...");
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${groqApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Groq API Error: ${response.status} - ${errorText}`);
    }

    const data = await response.json();
    const aiReview = data.choices[0].message.content;

    // Tambahkan jejak/badge di akhir review
    const finalComment = `${aiReview}\n\n---\n*Reviewed by GeetForge 🤖*`;

    // 5. Kirim Komentar Balik ke Pull Request GitHub
    console.log("Mengirim review ke GitHub PR...");
    const ghResponse = await fetch(`https://api.github.com/repos/${repo}/issues/${prNumber}/comments`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${githubToken}`,
        "Accept": "application/vnd.github.v3+json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ body: finalComment })
    });

    if (!ghResponse.ok) {
      const ghErrText = await ghResponse.text();
      throw new Error(`GitHub API Error: ${ghResponse.status} - ${ghErrText}`);
    }

    console.log("Review berhasil dikirim ke PR!");
  } catch (error) {
    console.error("Gagal menjalankan AI Agent:", error);
    process.exit(1);
  }
}

run();
